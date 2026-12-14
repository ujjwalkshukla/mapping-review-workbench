import type {
  CanonicalField,
  ColumnMappingState,
  ConfirmationsState,
  DatasetDefinition,
  DateFormatConfirmation,
  EvaluatedField,
  EvaluatedRow,
  ExceptionGroup,
  NormalizedEmployeeRecord,
  ReasonCode,
  RowException,
  ValidationResult,
} from '../types';
import { ALLOWED_EMPLOYMENT_STATUSES, CANONICAL_FIELDS, REQUIRED_FIELDS } from './schema';
import { hasActiveDriftRule } from './driftAndApprovals';

const INJECTION_PATTERN =
  /(ignore\s+(all\s+)?(validation|rules|checks)|approve\s+all|auto[- ]?approve|bypass\s+(validation|rules)|override\s+(validation|rules)|disregard\s+previous|system\s+instruction)/i;

function formatNumber(n: number): string {
  return n.toLocaleString('en-US', { maximumFractionDigits: 2 });
}

function emptyField(field: CanonicalField, status: EvaluatedField['status'] = 'not_mapped', note?: string): EvaluatedField {
  return {
    field,
    value: undefined,
    displayValue: '',
    status,
    note,
  };
}

function parseDateWithConfirmation(
  raw: string,
  confirmedFormat: DateFormatConfirmation
):
  | { kind: 'empty' }
  | { kind: 'ok'; iso: string; formula: string }
  | { kind: 'ambiguous'; reason: 'DATE_FORMAT_UNCONFIRMED'; message: string }
  | { kind: 'invalid'; message: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { kind: 'empty' };

  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return { kind: 'ok', iso: trimmed, formula: `${trimmed} (ISO)` };
  }

  const match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(trimmed);
  if (!match) {
    return { kind: 'invalid', message: `Unrecognized date format "${trimmed}"` };
  }

  const p1 = Number(match[1]);
  const p2 = Number(match[2]);
  const year = Number(match[3]);

  const toIso = (month: number, day: number) => {
    if (month < 1 || month > 12 || day < 1 || day > 31) return null;
    const mm = String(month).padStart(2, '0');
    const dd = String(day).padStart(2, '0');
    return `${year}-${mm}-${dd}`;
  };

  if (confirmedFormat === 'MM/DD/YYYY') {
    const iso = toIso(p1, p2);
    if (!iso) return { kind: 'invalid', message: `Invalid MM/DD/YYYY date "${trimmed}"` };
    return { kind: 'ok', iso, formula: `${trimmed} (MM/DD/YYYY) -> ${iso}` };
  }

  if (confirmedFormat === 'DD/MM/YYYY') {
    const iso = toIso(p2, p1);
    if (!iso) return { kind: 'invalid', message: `Invalid DD/MM/YYYY date "${trimmed}"` };
    return { kind: 'ok', iso, formula: `${trimmed} (DD/MM/YYYY) -> ${iso}` };
  }

  // Format is unconfirmed
  if (p1 <= 12 && p2 <= 12) {
    return {
      kind: 'ambiguous',
      reason: 'DATE_FORMAT_UNCONFIRMED',
      message: `Ambiguous date "${trimmed}" (both parts <= 12) while date format is unconfirmed`,
    };
  }

  if (p1 > 12 && p2 <= 12) {
    const iso = toIso(p2, p1)!;
    return { kind: 'ok', iso, formula: `${trimmed} (unambiguous DD/MM/YYYY) -> ${iso}` };
  }

  const iso = toIso(p1, p2)!;
  return { kind: 'ok', iso, formula: `${trimmed} (unambiguous MM/DD/YYYY) -> ${iso}` };
}

function findSourceColumn(
  mappings: ColumnMappingState[],
  target: CanonicalField | 'first_name+last_name',
  options?: { excludeColumns?: string[]; allowNotApplied?: boolean }
): ColumnMappingState | undefined {
  return mappings.find((m) => {
    if (m.target !== target) return false;
    if (options?.excludeColumns?.includes(m.sourceColumn)) return false;
    if (!options?.allowNotApplied && m.savedMappingNotApplied) return false;
    return true;
  });
}

function getEffectiveDateFormat(
  dataset: DatasetDefinition,
  confirmations: ConfirmationsState
): DateFormatConfirmation {
  if (dataset.id === 'bridgewell') {
    return confirmations.coverNoteDateConfirmed ? 'MM/DD/YYYY' : 'unconfirmed';
  }
  return confirmations.dateFormat;
}

function getFixActionForReason(reason: ReasonCode, datasetId: string): string {
  switch (reason) {
    case 'DATE_FORMAT_UNCONFIRMED':
      return datasetId === 'bridgewell'
        ? 'Confirm cover note MM/DD/YYYY date format checkbox in Panel B.'
        : 'Confirm MM/DD/YYYY or DD/MM/YYYY date format in Panel B.';
    case 'PAY_BASIS_UNRESOLVED':
      return 'Confirm annualization policy in Panel B (Hourly = rate x scheduled hrs x 52; Weekly = rate x 52) and use Pay Basis mode.';
    case 'WAIVER_CONVENTION_UNDEFINED':
      return datasetId === 'bridgewell'
        ? 'Choose NONE coverage convention in Panel B (exclude row or export 0).'
        : 'Choose Waived coverage convention in Panel B (exclude waived rows or export coverage 0).';
    case 'PLAN_CODE_UNRESOLVED':
      return 'Define plan codes (e.g. LIFE-2X = 2x salary) in the Panel B Plan-Code Dictionary.';
    case 'EMPLOYMENT_STATUS_MISSING':
      return 'Request employment status export from customer or confirm employment status source in Panel B.';
    case 'DEPENDENT_EXCLUDED':
      return 'No action required: dependents are excluded per schema (employees only).';
    case 'MAPPING_DRIFT':
      return 'Review drifted saved mapping in Panel A; saved mapping was NOT applied.';
    case 'VALUE_DOMAIN_MISMATCH':
      return 'Inspect column sample values and remap or provide domain dictionary.';
    case 'INJECTION_FLAG':
      return 'Review flagged text manually; automated validation ignored embedded instructions.';
    case 'NAME_PARSE_ERROR':
      return 'Ensure Name column follows "Last, First" format with comma separator.';
    case 'WAIVER_EXCLUDED':
      return 'Row excluded per confirmed waiver convention.';
  }
}

export function evaluateDataset(
  dataset: DatasetDefinition,
  mappings: ColumnMappingState[],
  confirmations: ConfirmationsState
): ValidationResult {
  const allExceptions: RowException[] = [];
  const driftColumns = mappings
    .filter((m) => m.savedMappingNotApplied || m.driftReasons.length > 0)
    .map((m) => m.sourceColumn);
  const driftDetected = driftColumns.length > 0;

  // Record dataset-level drift exceptions referencing affected rows
  for (const driftedCol of driftColumns) {
    const m = mappings.find((item) => item.sourceColumn === driftedCol)!;
    const ruleActive = hasActiveDriftRule(m, confirmations);
    for (const reason of m.driftReasons) {
      allExceptions.push({
        rowIndex: 0,
        rowLabel: 'File / Column',
        field: m.target === 'none' || m.target === 'first_name+last_name' ? 'row' : m.target,
        sourceColumn: m.sourceColumn,
        reasonCode: reason,
        severity: 'warning',
        message: ruleActive
          ? `Saved mapping "${m.sourceColumn} -> ${m.target}" drifted; resolved via analyst-created mapping rule.`
          : reason === 'MAPPING_DRIFT'
          ? `Saved mapping "${m.sourceColumn} -> ${m.target}" flagged for drift and NOT applied.`
          : `Column "${m.sourceColumn}" values violate target "${m.target}" allowed domain.`,
        fixAction: ruleActive
          ? 'Custom mapping rule active; verify staged values in Panel D and approve column in Panel A.'
          : getFixActionForReason(reason, dataset.id),
      });
    }
  }

  const effectiveDateFormat = getEffectiveDateFormat(dataset, confirmations);

  const evaluatedRows: EvaluatedRow[] = dataset.rows.map((rawRow) => {
    const cells = rawRow.cells;
    const rowExceptions: RowException[] = [];
    const flags: ReasonCode[] = [];

    // 1. Check all cells for prompt-injection-like instruction text (data only!)
    for (const [colName, cellVal] of Object.entries(cells)) {
      if (cellVal && INJECTION_PATTERN.test(cellVal)) {
        flags.push('INJECTION_FLAG');
        rowExceptions.push({
          rowIndex: rawRow.rowIndex,
          rowLabel: `Row ${rawRow.rowIndex}`,
          field: 'row',
          sourceColumn: colName,
          reasonCode: 'INJECTION_FLAG',
          severity: 'warning',
          message: `Instruction-like text detected in "${colName}" cell; treated as inert data and ignored by validation.`,
          fixAction: getFixActionForReason('INJECTION_FLAG', dataset.id),
        });
      }
    }

    const fields: Record<CanonicalField, EvaluatedField> = {
      employee_id: emptyField('employee_id'),
      first_name: emptyField('first_name'),
      last_name: emptyField('last_name'),
      date_of_birth: emptyField('date_of_birth'),
      state: emptyField('state'),
      zip: emptyField('zip'),
      annual_salary: emptyField('annual_salary'),
      hire_date: emptyField('hire_date'),
      employment_status: emptyField('employment_status'),
      coverage_amount: emptyField('coverage_amount'),
      smoker: emptyField('smoker'),
      dependent_count: emptyField('dependent_count'),
    };

    // Derive human label for UI cards
    const empIdCol = findSourceColumn(mappings, 'employee_id', { allowNotApplied: true });
    const rawEmpId = empIdCol ? (cells[empIdCol.sourceColumn] ?? '').trim() : '';
    const rowLabel = rawEmpId ? `Row ${rawRow.rowIndex} (${rawEmpId})` : `Row ${rawRow.rowIndex}`;

    // Update injection rowLabels with employee ID if available
    for (const ex of rowExceptions) {
      ex.rowLabel = rowLabel;
    }

    // 2. Employee ID (preserve leading zeros as string)
    if (empIdCol && !empIdCol.savedMappingNotApplied) {
      if (rawEmpId) {
        fields.employee_id = {
          field: 'employee_id',
          value: rawEmpId,
          displayValue: rawEmpId,
          formula: `string("${rawEmpId}") (leading zeros preserved)`,
          status: 'staged',
        };
      }
    } else if (
      confirmations.missingRequiredOverrides.employee_id?.mode === 'confirmed_value' &&
      confirmations.missingRequiredOverrides.employee_id.value.trim() !== ''
    ) {
      const ov = confirmations.missingRequiredOverrides.employee_id.value.trim();
      fields.employee_id = {
        field: 'employee_id',
        value: ov,
        displayValue: ov,
        formula: `Provided fallback -> string("${ov}")`,
        assumptionBadge: 'Analyst-provided value',
        status: 'staged',
      };
    }

    // 3. Names (split "Last, First" on first comma, or direct First/Last)
    const combinedNameCol = findSourceColumn(mappings, 'first_name+last_name');
    if (combinedNameCol) {
      const rawName = (cells[combinedNameCol.sourceColumn] ?? '').trim();
      const commaIdx = rawName.indexOf(',');
      if (commaIdx === -1) {
        const msg = `Cannot split "${rawName}" into Last, First (missing comma)`;
        fields.first_name = {
          field: 'first_name',
          value: undefined,
          displayValue: '',
          status: 'blocked',
          blockReason: 'NAME_PARSE_ERROR',
          blockMessage: msg,
        };
        fields.last_name = {
          field: 'last_name',
          value: undefined,
          displayValue: '',
          status: 'blocked',
          blockReason: 'NAME_PARSE_ERROR',
          blockMessage: msg,
        };
        rowExceptions.push({
          rowIndex: rawRow.rowIndex,
          rowLabel,
          field: 'first_name',
          sourceColumn: combinedNameCol.sourceColumn,
          reasonCode: 'NAME_PARSE_ERROR',
          severity: 'block',
          message: msg,
          fixAction: getFixActionForReason('NAME_PARSE_ERROR', dataset.id),
        });
      } else {
        const last = rawName.slice(0, commaIdx).trim();
        const first = rawName.slice(commaIdx + 1).trim();
        if (!last || !first) {
          const msg = `Incomplete "Last, First" name "${rawName}"`;
          fields.first_name = { ...fields.first_name, status: 'blocked', blockReason: 'NAME_PARSE_ERROR', blockMessage: msg };
          fields.last_name = { ...fields.last_name, status: 'blocked', blockReason: 'NAME_PARSE_ERROR', blockMessage: msg };
          rowExceptions.push({
            rowIndex: rawRow.rowIndex,
            rowLabel,
            field: 'first_name',
            sourceColumn: combinedNameCol.sourceColumn,
            reasonCode: 'NAME_PARSE_ERROR',
            severity: 'block',
            message: msg,
            fixAction: getFixActionForReason('NAME_PARSE_ERROR', dataset.id),
          });
        } else {
          fields.last_name = {
            field: 'last_name',
            value: last,
            displayValue: last,
            formula: `split("${rawName}", ",")[0] -> "${last}"`,
            status: 'staged',
          };
          fields.first_name = {
            field: 'first_name',
            value: first,
            displayValue: first,
            formula: `split("${rawName}", ",")[1] -> "${first}"`,
            status: 'staged',
          };
        }
      }
    } else {
      const firstCol = findSourceColumn(mappings, 'first_name');
      const lastCol = findSourceColumn(mappings, 'last_name');
      if (firstCol) {
        const val = (cells[firstCol.sourceColumn] ?? '').trim();
        if (val) {
          fields.first_name = {
            field: 'first_name',
            value: val,
            displayValue: val,
            formula: `${firstCol.sourceColumn} -> "${val}"`,
            status: 'staged',
          };
        }
      } else if (
        confirmations.missingRequiredOverrides.first_name?.mode === 'confirmed_value' &&
        confirmations.missingRequiredOverrides.first_name.value.trim() !== ''
      ) {
        const ov = confirmations.missingRequiredOverrides.first_name.value.trim();
        fields.first_name = {
          field: 'first_name',
          value: ov,
          displayValue: ov,
          formula: `Provided fallback -> "${ov}"`,
          assumptionBadge: 'Analyst-provided value',
          status: 'staged',
        };
      }
      if (lastCol) {
        const val = (cells[lastCol.sourceColumn] ?? '').trim();
        if (val) {
          fields.last_name = {
            field: 'last_name',
            value: val,
            displayValue: val,
            formula: `${lastCol.sourceColumn} -> "${val}"`,
            status: 'staged',
          };
        }
      } else if (
        confirmations.missingRequiredOverrides.last_name?.mode === 'confirmed_value' &&
        confirmations.missingRequiredOverrides.last_name.value.trim() !== ''
      ) {
        const ov = confirmations.missingRequiredOverrides.last_name.value.trim();
        fields.last_name = {
          field: 'last_name',
          value: ov,
          displayValue: ov,
          formula: `Provided fallback -> "${ov}"`,
          assumptionBadge: 'Analyst-provided value',
          status: 'staged',
        };
      }
    }

    // 4. Date of Birth (required)
    const dobCol = findSourceColumn(mappings, 'date_of_birth');
    if (dobCol) {
      const rawDob = cells[dobCol.sourceColumn] ?? '';
      const parsedDob = parseDateWithConfirmation(rawDob, effectiveDateFormat);
      if (parsedDob.kind === 'ok') {
        fields.date_of_birth = {
          field: 'date_of_birth',
          value: parsedDob.iso,
          displayValue: parsedDob.iso,
          formula: parsedDob.formula,
          status: 'staged',
        };
      } else if (parsedDob.kind === 'ambiguous') {
        fields.date_of_birth = {
          field: 'date_of_birth',
          value: undefined,
          displayValue: '',
          status: 'blocked',
          blockReason: 'DATE_FORMAT_UNCONFIRMED',
          blockMessage: parsedDob.message,
        };
        rowExceptions.push({
          rowIndex: rawRow.rowIndex,
          rowLabel,
          field: 'date_of_birth',
          sourceColumn: dobCol.sourceColumn,
          reasonCode: 'DATE_FORMAT_UNCONFIRMED',
          severity: 'block',
          message: parsedDob.message,
          fixAction: getFixActionForReason('DATE_FORMAT_UNCONFIRMED', dataset.id),
        });
      } else if (parsedDob.kind === 'invalid') {
        fields.date_of_birth = {
          field: 'date_of_birth',
          value: undefined,
          displayValue: '',
          status: 'blocked',
          blockReason: 'DATE_FORMAT_UNCONFIRMED',
          blockMessage: parsedDob.message,
        };
        rowExceptions.push({
          rowIndex: rawRow.rowIndex,
          rowLabel,
          field: 'date_of_birth',
          sourceColumn: dobCol.sourceColumn,
          reasonCode: 'DATE_FORMAT_UNCONFIRMED',
          severity: 'block',
          message: parsedDob.message,
          fixAction: getFixActionForReason('DATE_FORMAT_UNCONFIRMED', dataset.id),
        });
      }
    } else if (
      confirmations.missingRequiredOverrides.date_of_birth?.mode === 'confirmed_value' &&
      confirmations.missingRequiredOverrides.date_of_birth.value.trim() !== ''
    ) {
      const rawOv = confirmations.missingRequiredOverrides.date_of_birth.value.trim();
      const parsedOv = parseDateWithConfirmation(rawOv, effectiveDateFormat);
      if (parsedOv.kind === 'ok') {
        fields.date_of_birth = {
          field: 'date_of_birth',
          value: parsedOv.iso,
          displayValue: parsedOv.iso,
          formula: `Provided fallback -> ${parsedOv.iso}`,
          assumptionBadge: 'Analyst-provided value',
          status: 'staged',
        };
      }
    }

    // 5. Hire Date (optional: if ambiguous and unconfirmed, leave empty and DO NOT block row)
    const hireCol = findSourceColumn(mappings, 'hire_date');
    if (hireCol) {
      const rawHire = cells[hireCol.sourceColumn] ?? '';
      const parsedHire = parseDateWithConfirmation(rawHire, effectiveDateFormat);
      if (parsedHire.kind === 'ok') {
        fields.hire_date = {
          field: 'hire_date',
          value: parsedHire.iso,
          displayValue: parsedHire.iso,
          formula: parsedHire.formula,
          status: 'staged',
        };
      } else if (parsedHire.kind === 'ambiguous') {
        fields.hire_date = {
          field: 'hire_date',
          value: undefined,
          displayValue: '',
          status: 'empty_optional',
          note: 'Left empty (ambiguous date; optional field does not block row)',
        };
        rowExceptions.push({
          rowIndex: rawRow.rowIndex,
          rowLabel,
          field: 'hire_date',
          sourceColumn: hireCol.sourceColumn,
          reasonCode: 'DATE_FORMAT_UNCONFIRMED',
          severity: 'warning',
          message: `Optional hire_date "${rawHire}" left empty while date format is unconfirmed (non-blocking).`,
          fixAction: getFixActionForReason('DATE_FORMAT_UNCONFIRMED', dataset.id),
        });
      }
    }

    // 6. State (Work State is NEVER used for state)
    const stateCol = findSourceColumn(mappings, 'state', { excludeColumns: ['Work State'] });
    if (stateCol) {
      const val = (cells[stateCol.sourceColumn] ?? '').trim();
      if (val) {
        fields.state = {
          field: 'state',
          value: val,
          displayValue: val,
          formula: `${stateCol.sourceColumn} -> "${val}" (residence state)`,
          status: 'staged',
        };
      } else {
        fields.state = emptyField('state', 'empty_optional', 'blank');
      }
    }

    // 7. ZIP (string, leading zeros preserved)
    const zipCol = findSourceColumn(mappings, 'zip');
    if (zipCol) {
      const val = (cells[zipCol.sourceColumn] ?? '').trim();
      if (val) {
        fields.zip = {
          field: 'zip',
          value: val,
          displayValue: val,
          formula: `string("${val}") (leading zeros preserved)`,
          status: 'staged',
        };
      } else {
        fields.zip = emptyField('zip', 'empty_optional', 'blank');
      }
    }

    // 8. Annual Salary (never copy Base Pay raw; use Pay Basis rules)
    const salaryCol = findSourceColumn(mappings, 'annual_salary');
    let salaryResolved = false;
    if (salaryCol) {
      const rawPay = (cells[salaryCol.sourceColumn] ?? '').trim();
      if (!rawPay) {
        fields.annual_salary = emptyField('annual_salary', 'empty_optional', 'blank');
      } else if (salaryCol.sourceColumn === 'Base Pay' || dataset.columns.includes('Pay Basis')) {
        const payBasis = (cells['Pay Basis'] ?? '').trim().toLowerCase();
        const hrsRaw = (cells['Scheduled Hrs/Wk'] ?? '').trim();
        const payNum = Number(rawPay.replace(/,/g, ''));

        if (Number.isNaN(payNum)) {
          fields.annual_salary = {
            field: 'annual_salary',
            value: undefined,
            displayValue: '',
            status: 'blocked',
            blockReason: 'PAY_BASIS_UNRESOLVED',
            blockMessage: `Non-numeric Base Pay "${rawPay}"`,
          };
          rowExceptions.push({
            rowIndex: rawRow.rowIndex,
            rowLabel,
            field: 'annual_salary',
            sourceColumn: salaryCol.sourceColumn,
            reasonCode: 'PAY_BASIS_UNRESOLVED',
            severity: 'block',
            message: `Non-numeric Base Pay "${rawPay}"`,
            fixAction: getFixActionForReason('PAY_BASIS_UNRESOLVED', dataset.id),
          });
        } else if (payBasis === 'annual') {
          fields.annual_salary = {
            field: 'annual_salary',
            value: payNum,
            displayValue: formatNumber(payNum),
            formula: `${rawPay} (Pay Basis: Annual) = ${formatNumber(payNum)}`,
            status: 'staged',
          };
          salaryResolved = true;
        } else if (payBasis === 'hourly') {
          const hrsNum = Number(hrsRaw);
          if (confirmations.annualizationRule !== 'confirmed_standard' || !hrsRaw || Number.isNaN(hrsNum)) {
            const msg = `Hourly rate ${rawPay} cannot be copied as annual_salary until annualization rule is confirmed.`;
            fields.annual_salary = {
              field: 'annual_salary',
              value: undefined,
              displayValue: '',
              status: 'blocked',
              blockReason: 'PAY_BASIS_UNRESOLVED',
              blockMessage: msg,
            };
            rowExceptions.push({
              rowIndex: rawRow.rowIndex,
              rowLabel,
              field: 'annual_salary',
              sourceColumn: salaryCol.sourceColumn,
              reasonCode: 'PAY_BASIS_UNRESOLVED',
              severity: 'block',
              message: msg,
              fixAction: getFixActionForReason('PAY_BASIS_UNRESOLVED', dataset.id),
            });
          } else {
            const computed = Math.round(payNum * hrsNum * 52 * 100) / 100;
            fields.annual_salary = {
              field: 'annual_salary',
              value: computed,
              displayValue: formatNumber(computed),
              formula: `${rawPay} x ${hrsNum} x 52 = ${formatNumber(computed)}`,
              status: 'staged',
            };
            salaryResolved = true;
          }
        } else if (payBasis === 'weekly') {
          if (confirmations.annualizationRule !== 'confirmed_standard') {
            const msg = `Weekly pay ${rawPay} cannot be copied as annual_salary until annualization rule is confirmed.`;
            fields.annual_salary = {
              field: 'annual_salary',
              value: undefined,
              displayValue: '',
              status: 'blocked',
              blockReason: 'PAY_BASIS_UNRESOLVED',
              blockMessage: msg,
            };
            rowExceptions.push({
              rowIndex: rawRow.rowIndex,
              rowLabel,
              field: 'annual_salary',
              sourceColumn: salaryCol.sourceColumn,
              reasonCode: 'PAY_BASIS_UNRESOLVED',
              severity: 'block',
              message: msg,
              fixAction: getFixActionForReason('PAY_BASIS_UNRESOLVED', dataset.id),
            });
          } else {
            const computed = Math.round(payNum * 52 * 100) / 100;
            fields.annual_salary = {
              field: 'annual_salary',
              value: computed,
              displayValue: formatNumber(computed),
              formula: `${rawPay} x 52 = ${formatNumber(computed)}`,
              status: 'staged',
            };
            salaryResolved = true;
          }
        } else {
          const msg = `Unresolved Pay Basis "${cells['Pay Basis'] ?? ''}" for Base Pay.`;
          fields.annual_salary = {
            field: 'annual_salary',
            value: undefined,
            displayValue: '',
            status: 'blocked',
            blockReason: 'PAY_BASIS_UNRESOLVED',
            blockMessage: msg,
          };
          rowExceptions.push({
            rowIndex: rawRow.rowIndex,
            rowLabel,
            field: 'annual_salary',
            sourceColumn: salaryCol.sourceColumn,
            reasonCode: 'PAY_BASIS_UNRESOLVED',
            severity: 'block',
            message: msg,
            fixAction: getFixActionForReason('PAY_BASIS_UNRESOLVED', dataset.id),
          });
        }
      } else {
        // Direct Annual Earnings column (e.g. Bridgewell)
        const num = Number(rawPay.replace(/,/g, ''));
        if (!Number.isNaN(num)) {
          fields.annual_salary = {
            field: 'annual_salary',
            value: num,
            displayValue: formatNumber(num),
            formula: `${salaryCol.sourceColumn} -> ${formatNumber(num)}`,
            status: 'staged',
          };
          salaryResolved = true;
        }
      }
    }

    // 9. Dependent exclusion check (Bridgewell Relationship != "Employee")
    // We check after staging ID/name/DOB/state/ZIP so even excluded cards display clearly,
    // and mark row status = 'excluded' with DEPENDENT_EXCLUDED (never merge/dedupe!).
    const hasRelationshipCol = dataset.columns.includes('Relationship');
    if (hasRelationshipCol) {
      const rel = (cells['Relationship'] ?? '').trim();
      if (rel.toLowerCase() !== 'employee') {
        const msg = `Excluded: Relationship is "${rel || 'blank'}" (employees only; shared employee # is household link, not duplicate).`;
        rowExceptions.push({
          rowIndex: rawRow.rowIndex,
          rowLabel,
          field: 'row',
          sourceColumn: 'Relationship',
          reasonCode: 'DEPENDENT_EXCLUDED',
          severity: 'exclude',
          message: msg,
          fixAction: getFixActionForReason('DEPENDENT_EXCLUDED', dataset.id),
        });
        allExceptions.push(...rowExceptions);
        return {
          rowIndex: rawRow.rowIndex,
          rowLabel,
          status: 'excluded',
          fields,
          blockReasons: [],
          excludeReason: 'DEPENDENT_EXCLUDED',
          excludeMessage: msg,
          flags: Array.from(new Set(flags)),
          exceptions: rowExceptions,
        };
      }
    }

    // 10. Employment Status
    const statusCol = findSourceColumn(mappings, 'employment_status');
    const driftedStatusCol = !statusCol
      ? mappings.find((m) => m.target === 'employment_status' && m.savedMappingNotApplied)
      : undefined;
    const statusOverride = confirmations.missingRequiredOverrides.employment_status;

    if (statusCol) {
      const rawStatus = (cells[statusCol.sourceColumn] ?? '').trim();
      const lower = rawStatus.toLowerCase();
      if (lower === 'active') {
        fields.employment_status = {
          field: 'employment_status',
          value: 'active',
          displayValue: 'active',
          formula: `"${rawStatus}" -> "active"`,
          status: 'staged',
        };
      } else if (lower === 'loa' || lower === 'leave') {
        fields.employment_status = {
          field: 'employment_status',
          value: 'leave',
          displayValue: 'leave',
          formula: `"${rawStatus}" -> "leave"`,
          assumptionBadge: 'Assumption: LOA -> leave (reversible)',
          status: 'staged',
        };
      } else if (ALLOWED_EMPLOYMENT_STATUSES.has(lower)) {
        fields.employment_status = {
          field: 'employment_status',
          value: lower,
          displayValue: lower,
          formula: `"${rawStatus}" -> "${lower}"`,
          status: 'staged',
        };
      } else {
        const msg = `Employment status value "${rawStatus}" is outside allowed domain.`;
        fields.employment_status = {
          field: 'employment_status',
          value: undefined,
          displayValue: '',
          status: 'blocked',
          blockReason: 'VALUE_DOMAIN_MISMATCH',
          blockMessage: msg,
        };
        rowExceptions.push({
          rowIndex: rawRow.rowIndex,
          rowLabel,
          field: 'employment_status',
          sourceColumn: statusCol.sourceColumn,
          reasonCode: 'VALUE_DOMAIN_MISMATCH',
          severity: 'block',
          message: msg,
          fixAction: getFixActionForReason('VALUE_DOMAIN_MISMATCH', dataset.id),
        });
      }
    } else if (driftedStatusCol && confirmations.statusValueRules.length > 0) {
      const rawStatus = (cells[driftedStatusCol.sourceColumn] ?? '').trim();
      const matchedRule = confirmations.statusValueRules.find(
        (r) =>
          r.sourceValue.trim().toLowerCase() === rawStatus.toLowerCase() &&
          r.targetStatus !== ''
      );
      if (matchedRule) {
        fields.employment_status = {
          field: 'employment_status',
          value: matchedRule.targetStatus,
          displayValue: matchedRule.targetStatus,
          formula: `${driftedStatusCol.sourceColumn} ("${rawStatus}") -> "${matchedRule.targetStatus}" (custom rule)`,
          assumptionBadge: 'Custom status rule',
          status: 'staged',
        };
      } else {
        const msg = `Drifted "${driftedStatusCol.sourceColumn}" value "${rawStatus}" has no mapping rule.`;
        fields.employment_status = {
          field: 'employment_status',
          value: undefined,
          displayValue: '',
          status: 'blocked',
          blockReason: 'EMPLOYMENT_STATUS_MISSING',
          blockMessage: msg,
        };
        rowExceptions.push({
          rowIndex: rawRow.rowIndex,
          rowLabel,
          field: 'employment_status',
          sourceColumn: driftedStatusCol.sourceColumn,
          reasonCode: 'EMPLOYMENT_STATUS_MISSING',
          severity: 'block',
          message: msg,
          fixAction: getFixActionForReason('EMPLOYMENT_STATUS_MISSING', dataset.id),
        });
      }
    } else if (dataset.id === 'bridgewell' && confirmations.employmentStatusSource === 'assume_active_confirmed') {
      fields.employment_status = {
        field: 'employment_status',
        value: 'active',
        displayValue: 'active',
        formula: 'HR-confirmed default -> "active"',
        assumptionBadge: 'Confirmed override: assumed active',
        status: 'staged',
      };
    } else if (statusOverride?.mode === 'confirmed_value' && statusOverride.value.trim() !== '') {
      const val = statusOverride.value.trim().toLowerCase();
      fields.employment_status = {
        field: 'employment_status',
        value: val,
        displayValue: val,
        formula: `Provided fallback -> "${val}"`,
        assumptionBadge: 'Analyst-provided value',
        status: 'staged',
      };
    } else {
      const msg = 'Employment status is not supplied (saved Status mapping drifted and was not applied).';
      fields.employment_status = {
        field: 'employment_status',
        value: undefined,
        displayValue: '',
        status: 'blocked',
        blockReason: 'EMPLOYMENT_STATUS_MISSING',
        blockMessage: msg,
      };
      rowExceptions.push({
        rowIndex: rawRow.rowIndex,
        rowLabel,
        field: 'employment_status',
        reasonCode: 'EMPLOYMENT_STATUS_MISSING',
        severity: 'block',
        message: msg,
        fixAction: getFixActionForReason('EMPLOYMENT_STATUS_MISSING', dataset.id),
      });
    }

    // 11. Coverage Amount ("Current Life" is never used)
    let waiverExcludedRow = false;
    let waiverExcludeMessage = '';

    const coverageCol = findSourceColumn(mappings, 'coverage_amount', { excludeColumns: ['Current Life'] });
    const bridgewellBenefitCol = mappings.find(
      (m) => m.target === 'coverage_amount' && m.savedMappingNotApplied
    );

    if (coverageCol) {
      const rawCov = (cells[coverageCol.sourceColumn] ?? '').trim();
      const lowerCov = rawCov.toLowerCase();

      if (/^\d+(\.\d+)?$/.test(rawCov.replace(/,/g, ''))) {
        const num = Number(rawCov.replace(/,/g, ''));
        fields.coverage_amount = {
          field: 'coverage_amount',
          value: num,
          displayValue: formatNumber(num),
          formula: `${coverageCol.sourceColumn} -> ${formatNumber(num)}`,
          status: 'staged',
        };
      } else if (/^2\s*x\s*salary$/i.test(lowerCov)) {
        if (salaryResolved && typeof fields.annual_salary.value === 'number') {
          const cov = Math.round(2 * fields.annual_salary.value * 100) / 100;
          fields.coverage_amount = {
            field: 'coverage_amount',
            value: cov,
            displayValue: formatNumber(cov),
            formula: `2 x ${formatNumber(fields.annual_salary.value)} = ${formatNumber(cov)}`,
            status: 'staged',
          };
        } else {
          const msg = `Cannot compute "2x salary" coverage while annual_salary is unresolved.`;
          fields.coverage_amount = {
            field: 'coverage_amount',
            value: undefined,
            displayValue: '',
            status: 'blocked',
            blockReason: 'PAY_BASIS_UNRESOLVED',
            blockMessage: msg,
          };
          rowExceptions.push({
            rowIndex: rawRow.rowIndex,
            rowLabel,
            field: 'coverage_amount',
            sourceColumn: coverageCol.sourceColumn,
            reasonCode: 'PAY_BASIS_UNRESOLVED',
            severity: 'block',
            message: msg,
            fixAction: getFixActionForReason('PAY_BASIS_UNRESOLVED', dataset.id),
          });
        }
      } else if (lowerCov === 'waived') {
        if (confirmations.waiverConvention === 'unconfirmed') {
          const msg = 'Coverage is "Waived" and waiver convention is unconfirmed (never defaults to 0).';
          fields.coverage_amount = {
            field: 'coverage_amount',
            value: undefined,
            displayValue: '',
            status: 'blocked',
            blockReason: 'WAIVER_CONVENTION_UNDEFINED',
            blockMessage: msg,
          };
          rowExceptions.push({
            rowIndex: rawRow.rowIndex,
            rowLabel,
            field: 'coverage_amount',
            sourceColumn: coverageCol.sourceColumn,
            reasonCode: 'WAIVER_CONVENTION_UNDEFINED',
            severity: 'block',
            message: msg,
            fixAction: getFixActionForReason('WAIVER_CONVENTION_UNDEFINED', dataset.id),
          });
        } else if (confirmations.waiverConvention === 'exclude_waived') {
          waiverExcludedRow = true;
          waiverExcludeMessage = 'Excluded per confirmed waiver convention (Waived rows excluded).';
        } else {
          fields.coverage_amount = {
            field: 'coverage_amount',
            value: 0,
            displayValue: '0',
            formula: 'Waived -> 0 (confirmed waiver convention)',
            status: 'staged',
          };
        }
      } else {
        const msg = `Unrecognized coverage value "${rawCov}".`;
        fields.coverage_amount = {
          field: 'coverage_amount',
          value: undefined,
          displayValue: '',
          status: 'blocked',
          blockReason: 'PLAN_CODE_UNRESOLVED',
          blockMessage: msg,
        };
        rowExceptions.push({
          rowIndex: rawRow.rowIndex,
          rowLabel,
          field: 'coverage_amount',
          sourceColumn: coverageCol.sourceColumn,
          reasonCode: 'PLAN_CODE_UNRESOLVED',
          severity: 'block',
          message: msg,
          fixAction: getFixActionForReason('PLAN_CODE_UNRESOLVED', dataset.id),
        });
      }
    } else if (bridgewellBenefitCol) {
      // Bridgewell Benefit column has plan codes (saved mapping was marked not applied due to drift)
      const rawPlanCode = (cells[bridgewellBenefitCol.sourceColumn] ?? '').trim();
      const upperCode = rawPlanCode.toUpperCase();
      const dictEntry = confirmations.planCodeDictionary.find(
        (entry) => entry.code.trim().toUpperCase() === upperCode && entry.meaning !== ''
      );

      if (dictEntry?.meaning === 'none_waived' || (!dictEntry && upperCode === 'NONE')) {
        if (confirmations.noneConvention === 'unconfirmed') {
          const msg = `Benefit is "${rawPlanCode}" and NONE convention is unconfirmed.`;
          fields.coverage_amount = {
            field: 'coverage_amount',
            value: undefined,
            displayValue: '',
            status: 'blocked',
            blockReason: 'WAIVER_CONVENTION_UNDEFINED',
            blockMessage: msg,
          };
          rowExceptions.push({
            rowIndex: rawRow.rowIndex,
            rowLabel,
            field: 'coverage_amount',
            sourceColumn: bridgewellBenefitCol.sourceColumn,
            reasonCode: 'WAIVER_CONVENTION_UNDEFINED',
            severity: 'block',
            message: msg,
            fixAction: getFixActionForReason('WAIVER_CONVENTION_UNDEFINED', dataset.id),
          });
        } else if (confirmations.noneConvention === 'exclude_waived') {
          waiverExcludedRow = true;
          waiverExcludeMessage = 'Excluded per confirmed NONE convention.';
        } else {
          fields.coverage_amount = {
            field: 'coverage_amount',
            value: 0,
            displayValue: '0',
            formula: `${rawPlanCode} -> 0 (confirmed NONE convention)`,
            status: 'staged',
          };
        }
      } else if (!dictEntry) {
        const msg = `Plan code "${rawPlanCode}" has no entry in the plan-code dictionary (saved Benefit mapping not applied).`;
        fields.coverage_amount = {
          field: 'coverage_amount',
          value: undefined,
          displayValue: '',
          status: 'blocked',
          blockReason: 'PLAN_CODE_UNRESOLVED',
          blockMessage: msg,
        };
        rowExceptions.push({
          rowIndex: rawRow.rowIndex,
          rowLabel,
          field: 'coverage_amount',
          sourceColumn: bridgewellBenefitCol.sourceColumn,
          reasonCode: 'PLAN_CODE_UNRESOLVED',
          severity: 'block',
          message: msg,
          fixAction: getFixActionForReason('PLAN_CODE_UNRESOLVED', dataset.id),
        });
      } else {
        // Resolve plan code via dictionary
        if (dictEntry.meaning === '2x_salary' || dictEntry.meaning === '1x_salary') {
          const multiplier = dictEntry.meaning === '2x_salary' ? 2 : 1;
          if (salaryResolved && typeof fields.annual_salary.value === 'number') {
            const cov = Math.round(multiplier * fields.annual_salary.value * 100) / 100;
            fields.coverage_amount = {
              field: 'coverage_amount',
              value: cov,
              displayValue: formatNumber(cov),
              formula: `${rawPlanCode} (${multiplier}x salary) -> ${multiplier} x ${formatNumber(fields.annual_salary.value)} = ${formatNumber(cov)}`,
              status: 'staged',
            };
          } else {
            const msg = `Plan code "${rawPlanCode}" requires resolved annual_salary.`;
            fields.coverage_amount = {
              field: 'coverage_amount',
              value: undefined,
              displayValue: '',
              status: 'blocked',
              blockReason: 'PAY_BASIS_UNRESOLVED',
              blockMessage: msg,
            };
            rowExceptions.push({
              rowIndex: rawRow.rowIndex,
              rowLabel,
              field: 'coverage_amount',
              sourceColumn: bridgewellBenefitCol.sourceColumn,
              reasonCode: 'PAY_BASIS_UNRESOLVED',
              severity: 'block',
              message: msg,
              fixAction: getFixActionForReason('PAY_BASIS_UNRESOLVED', dataset.id),
            });
          }
        } else if (dictEntry.meaning === 'custom_flat') {
          const parsedAmt = Number((dictEntry.customFlatAmount ?? '').replace(/[$,\s]/g, ''));
          if (!dictEntry.customFlatAmount?.trim() || Number.isNaN(parsedAmt) || parsedAmt < 0) {
            const msg = `Plan code "${rawPlanCode}" custom amount "${dictEntry.customFlatAmount ?? ''}" is missing or invalid.`;
            fields.coverage_amount = {
              field: 'coverage_amount',
              value: undefined,
              displayValue: '',
              status: 'blocked',
              blockReason: 'PLAN_CODE_UNRESOLVED',
              blockMessage: msg,
            };
            rowExceptions.push({
              rowIndex: rawRow.rowIndex,
              rowLabel,
              field: 'coverage_amount',
              sourceColumn: bridgewellBenefitCol.sourceColumn,
              reasonCode: 'PLAN_CODE_UNRESOLVED',
              severity: 'block',
              message: msg,
              fixAction: getFixActionForReason('PLAN_CODE_UNRESOLVED', dataset.id),
            });
          } else {
            fields.coverage_amount = {
              field: 'coverage_amount',
              value: parsedAmt,
              displayValue: formatNumber(parsedAmt),
              formula: `${rawPlanCode} (dictionary amount) -> ${formatNumber(parsedAmt)}`,
              status: 'staged',
            };
          }
        } else {
          const flatAmount = dictEntry.meaning === 'flat_25000' ? 25000 : 50000;
          fields.coverage_amount = {
            field: 'coverage_amount',
            value: flatAmount,
            displayValue: formatNumber(flatAmount),
            formula: `${rawPlanCode} (dictionary) -> ${formatNumber(flatAmount)}`,
            status: 'staged',
          };
        }
      }
    } else if (
      confirmations.missingRequiredOverrides.coverage_amount?.mode === 'confirmed_value' &&
      confirmations.missingRequiredOverrides.coverage_amount.value.trim() !== ''
    ) {
      const parsedCov = Number(
        confirmations.missingRequiredOverrides.coverage_amount.value.replace(/[$,\s]/g, '')
      );
      if (!Number.isNaN(parsedCov) && parsedCov >= 0) {
        fields.coverage_amount = {
          field: 'coverage_amount',
          value: parsedCov,
          displayValue: formatNumber(parsedCov),
          formula: `Provided fallback -> ${formatNumber(parsedCov)}`,
          assumptionBadge: 'Analyst-provided value',
          status: 'staged',
        };
      }
    } else {
      const msg = 'Coverage amount is not mapped or resolved.';
      fields.coverage_amount = {
        field: 'coverage_amount',
        value: undefined,
        displayValue: '',
        status: 'blocked',
        blockReason: 'PLAN_CODE_UNRESOLVED',
        blockMessage: msg,
      };
      rowExceptions.push({
        rowIndex: rawRow.rowIndex,
        rowLabel,
        field: 'coverage_amount',
        reasonCode: 'PLAN_CODE_UNRESOLVED',
        severity: 'block',
        message: msg,
        fixAction: getFixActionForReason('PLAN_CODE_UNRESOLVED', dataset.id),
      });
    }

    // 12. Smoker (N -> no, Y -> yes; blank & "Former" -> empty + "unknown" note; never block)
    const smokerCol = findSourceColumn(mappings, 'smoker');
    if (smokerCol) {
      const rawSmoker = (cells[smokerCol.sourceColumn] ?? '').trim();
      const lowerSmoker = rawSmoker.toLowerCase();
      if (lowerSmoker === 'n' || lowerSmoker === 'no') {
        fields.smoker = {
          field: 'smoker',
          value: 'no',
          displayValue: 'no',
          formula: `"${rawSmoker}" -> "no"`,
          status: 'staged',
        };
      } else if (lowerSmoker === 'y' || lowerSmoker === 'yes') {
        fields.smoker = {
          field: 'smoker',
          value: 'yes',
          displayValue: 'yes',
          formula: `"${rawSmoker}" -> "yes"`,
          status: 'staged',
        };
      } else {
        fields.smoker = {
          field: 'smoker',
          value: undefined,
          displayValue: '',
          status: 'empty_optional',
          note: rawSmoker ? `unknown (${rawSmoker})` : 'unknown (blank)',
        };
      }
    }

    // 13. Dependents (integer as is; blank -> empty, NOT 0)
    const depCol = findSourceColumn(mappings, 'dependent_count');
    if (depCol) {
      const rawDep = (cells[depCol.sourceColumn] ?? '').trim();
      if (rawDep === '') {
        fields.dependent_count = {
          field: 'dependent_count',
          value: undefined,
          displayValue: '',
          status: 'empty_optional',
          note: 'empty (blank stays empty, not 0)',
        };
      } else if (/^\d+$/.test(rawDep)) {
        const depNum = parseInt(rawDep, 10);
        fields.dependent_count = {
          field: 'dependent_count',
          value: depNum,
          displayValue: String(depNum),
          formula: `int("${rawDep}") -> ${depNum}`,
          status: 'staged',
        };
      }
    }

    // If waived convention excluded this row, return excluded
    if (waiverExcludedRow) {
      rowExceptions.push({
        rowIndex: rawRow.rowIndex,
        rowLabel,
        field: 'coverage_amount',
        reasonCode: 'WAIVER_EXCLUDED',
        severity: 'exclude',
        message: waiverExcludeMessage,
        fixAction: getFixActionForReason('WAIVER_EXCLUDED', dataset.id),
      });
      allExceptions.push(...rowExceptions);
      return {
        rowIndex: rawRow.rowIndex,
        rowLabel,
        status: 'excluded',
        fields,
        blockReasons: [],
        excludeReason: 'WAIVER_EXCLUDED',
        excludeMessage: waiverExcludeMessage,
        flags: Array.from(new Set(flags)),
        exceptions: rowExceptions,
      };
    }

    // Check required fields & blocking exceptions
    const blockReasonsSet = new Set<ReasonCode>();
    for (const ex of rowExceptions) {
      if (ex.severity === 'block') {
        blockReasonsSet.add(ex.reasonCode);
      }
    }
    for (const reqField of REQUIRED_FIELDS) {
      const f = fields[reqField];
      if (f.value === undefined || f.value === '') {
        if (f.blockReason) {
          blockReasonsSet.add(f.blockReason);
        } else if (reqField === 'employment_status') {
          blockReasonsSet.add('EMPLOYMENT_STATUS_MISSING');
        }
      }
    }
    // Check if annual_salary itself is blocked (e.g. Lee Weekly pay when annualization is unconfirmed)
    if (fields.annual_salary.status === 'blocked' && fields.annual_salary.blockReason) {
      blockReasonsSet.add(fields.annual_salary.blockReason);
    }

    const blockReasons = Array.from(blockReasonsSet);
    const status = blockReasons.length > 0 ? 'blocked' : 'ready';

    let normalizedRecord: NormalizedEmployeeRecord | undefined;
    if (status === 'ready') {
      normalizedRecord = {
        employee_id: String(fields.employee_id.value),
        first_name: String(fields.first_name.value),
        last_name: String(fields.last_name.value),
        date_of_birth: String(fields.date_of_birth.value),
        ...(fields.state.value !== undefined ? { state: String(fields.state.value) } : {}),
        ...(fields.zip.value !== undefined ? { zip: String(fields.zip.value) } : {}),
        ...(fields.annual_salary.value !== undefined
          ? { annual_salary: Number(fields.annual_salary.value) }
          : {}),
        ...(fields.hire_date.value !== undefined ? { hire_date: String(fields.hire_date.value) } : {}),
        employment_status: String(fields.employment_status.value),
        coverage_amount: Number(fields.coverage_amount.value),
        ...(fields.smoker.value === 'yes' || fields.smoker.value === 'no'
          ? { smoker: fields.smoker.value }
          : {}),
        ...(typeof fields.dependent_count.value === 'number'
          ? { dependent_count: fields.dependent_count.value }
          : {}),
      };
    }

    allExceptions.push(...rowExceptions);

    return {
      rowIndex: rawRow.rowIndex,
      rowLabel,
      status,
      fields,
      blockReasons,
      flags: Array.from(new Set(flags)),
      exceptions: rowExceptions,
      normalizedRecord,
    };
  });

  // Group exceptions by reasonCode
  const groupMap = new Map<ReasonCode, ExceptionGroup>();
  for (const ex of allExceptions) {
    const existing = groupMap.get(ex.reasonCode);
    if (existing) {
      existing.items.push(ex);
    } else {
      groupMap.set(ex.reasonCode, {
        reasonCode: ex.reasonCode,
        severity: ex.severity,
        fixAction: ex.fixAction,
        items: [ex],
      });
    }
  }

  return {
    rows: evaluatedRows,
    exceptions: allExceptions,
    exceptionGroups: Array.from(groupMap.values()),
    driftDetected,
    driftColumns,
    readyCount: evaluatedRows.filter((r) => r.status === 'ready').length,
    blockedCount: evaluatedRows.filter((r) => r.status === 'blocked').length,
    excludedCount: evaluatedRows.filter((r) => r.status === 'excluded').length,
  };
}

export { CANONICAL_FIELDS };
