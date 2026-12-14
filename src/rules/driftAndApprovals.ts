import type {
  CanonicalField,
  ColumnMappingState,
  ConfirmationsState,
  DatasetDefinition,
  MappingTarget,
  ReasonCode,
  SalaryTransformMode,
} from '../types';
import { ALLOWED_EMPLOYMENT_STATUSES, getRiskTier, REQUIRED_FIELDS } from './schema';

export function createInitialConfirmations(): ConfirmationsState {
  return {
    dateFormat: 'unconfirmed',
    annualizationRule: 'unconfirmed',
    waiverConvention: 'unconfirmed',
    employmentStatusSource: 'not_provided',
    planCodeDictionary: [],
    statusValueRules: [],
    missingRequiredOverrides: {},
    noneConvention: 'unconfirmed',
    coverNoteDateConfirmed: false,
    audit: {
      who: '',
      source: '',
      timestamp: '',
    },
  };
}

export function hasActiveDriftRule(
  mapping: ColumnMappingState,
  confirmations: ConfirmationsState
): boolean {
  if (!mapping.savedMappingNotApplied) return false;
  if (mapping.target === 'coverage_amount') {
    return confirmations.planCodeDictionary.some(
      (p) => p.code.trim() !== '' && p.meaning !== ''
    );
  }
  if (mapping.target === 'employment_status') {
    return confirmations.statusValueRules.some(
      (r) => r.sourceValue.trim() !== '' && r.targetStatus !== ''
    );
  }
  return false;
}

export function getMissingRequiredTargets(
  mappings: ColumnMappingState[],
  confirmations: ConfirmationsState
): CanonicalField[] {
  const covered = new Set<CanonicalField>();
  for (const m of mappings) {
    if (m.target === 'none') continue;
    if (m.savedMappingNotApplied && !hasActiveDriftRule(m, confirmations)) continue;
    if (m.target === 'first_name+last_name') {
      covered.add('first_name');
      covered.add('last_name');
    } else {
      covered.add(m.target);
    }
  }
  return REQUIRED_FIELDS.filter((req) => !covered.has(req));
}

export interface DriftCheckResult {
  notApplied: boolean;
  reasons: ReasonCode[];
  detail?: string;
}

/**
 * Checks whether a saved mapping from a prior month matches the actual value domain
 * of the new upload. Never silently applies drifted mappings.
 */
export function checkSavedMappingDrift(
  dataset: DatasetDefinition,
  sourceColumn: string,
  target: MappingTarget
): DriftCheckResult {
  const values = dataset.rows
    .map((r) => (r.cells[sourceColumn] ?? '').trim())
    .filter((v) => v.length > 0);

  if (target === 'employment_status') {
    const invalidValues = values.filter(
      (v) => !ALLOWED_EMPLOYMENT_STATUSES.has(v.toLowerCase())
    );
    if (invalidValues.length > 0) {
      return {
        notApplied: true,
        reasons: ['MAPPING_DRIFT', 'VALUE_DOMAIN_MISMATCH'],
        detail: `Values do not match employment status domain`,
      };
    }
  }

  if (target === 'coverage_amount') {
    const nonNumericOrPlanCodes = values.filter((v) => {
      const lower = v.toLowerCase();
      if (lower === 'waived') return false;
      if (/^\d+(\.\d+)?\s*x\s*salary$/i.test(lower)) return false;
      return !/^\d+(\.\d+)?$/.test(v.replace(/,/g, ''));
    });
    if (nonNumericOrPlanCodes.length > 0) {
      return {
        notApplied: true,
        reasons: ['MAPPING_DRIFT', 'VALUE_DOMAIN_MISMATCH'],
        detail: `Values are plan codes / non-numeric coverage codes`,
      };
    }
  }

  return { notApplied: false, reasons: [] };
}

export function createInitialMappings(dataset: DatasetDefinition): ColumnMappingState[] {
  return dataset.columns.map((col) => {
    const suggestion = dataset.suggestions.find((s) => s.sourceColumn === col);
    const target: MappingTarget = suggestion ? suggestion.suggestedTarget : 'none';
    const isSavedMapping = Boolean(suggestion?.isSavedMapping);
    const salaryTransformMode: SalaryTransformMode = suggestion?.riskyRawSalary
      ? 'raw_direct'
      : 'pay_basis_annualization';

    let savedMappingNotApplied = false;
    let driftReasons: ReasonCode[] = [];

    if (isSavedMapping) {
      const drift = checkSavedMappingDrift(dataset, col, target);
      savedMappingNotApplied = drift.notApplied;
      driftReasons = drift.reasons;
    }

    return {
      sourceColumn: col,
      target,
      initialTarget: target,
      salaryTransformMode,
      isSavedMapping,
      savedMappingNotApplied,
      driftReasons,
      approvalStatus: 'unapproved',
      history: [],
    };
  });
}

function getDuplicateTargets(mappings: ColumnMappingState[]): Set<MappingTarget> {
  const counts = new Map<MappingTarget, number>();
  for (const m of mappings) {
    if (m.target === 'none') continue;
    counts.set(m.target, (counts.get(m.target) ?? 0) + 1);
  }
  const duplicates = new Set<MappingTarget>();
  for (const [target, count] of counts.entries()) {
    if (count > 1) duplicates.add(target);
  }
  return duplicates;
}

export function computeFieldFingerprint(
  dataset: DatasetDefinition,
  fileVersion: number,
  mapping: ColumnMappingState,
  allMappings: ColumnMappingState[],
  confirmations: ConfirmationsState
): string {
  const base = `${dataset.id}@v${fileVersion}|${mapping.sourceColumn}->${mapping.target}|mode:${mapping.salaryTransformMode}|notApplied:${mapping.savedMappingNotApplied}`;

  if (mapping.target === 'date_of_birth' || mapping.target === 'hire_date') {
    const effectiveDate =
      dataset.id === 'bridgewell'
        ? confirmations.coverNoteDateConfirmed
          ? 'MM/DD/YYYY'
          : 'unconfirmed'
        : confirmations.dateFormat;
    return `${base}|dateFormat:${effectiveDate}`;
  }

  if (mapping.target === 'annual_salary') {
    const payBasisCol = allMappings.find((m) => m.sourceColumn === 'Pay Basis')?.target ?? 'raw';
    const hrsCol = allMappings.find((m) => m.sourceColumn === 'Scheduled Hrs/Wk')?.target ?? 'raw';
    const annualRule =
      dataset.id === 'northstar' ? confirmations.annualizationRule : 'direct_annual';
    return `${base}|annualRule:${annualRule}|upstream:PayBasis(${payBasisCol}),Hrs(${hrsCol})`;
  }

  if (mapping.target === 'coverage_amount') {
    const salaryMapping = allMappings.find((m) => m.target === 'annual_salary');
    const salaryFp = salaryMapping
      ? computeFieldFingerprint(dataset, fileVersion, salaryMapping, allMappings, confirmations)
      : 'no_salary_mapping';
    const planDictKey = confirmations.planCodeDictionary
      .map((p) => `${p.code}=${p.meaning}:${p.customFlatAmount ?? ''}`)
      .join(';');
    const waiverKey =
      dataset.id === 'northstar' ? confirmations.waiverConvention : confirmations.noneConvention;
    return `${base}|waiver:${waiverKey}|planDict:[${planDictKey}]|upstreamSalary:[${salaryFp}]`;
  }

  if (mapping.target === 'employment_status') {
    const sourceRule =
      dataset.id === 'bridgewell' ? confirmations.employmentStatusSource : 'status_col';
    const statusRulesKey = confirmations.statusValueRules
      .map((r) => `${r.sourceValue}=${r.targetStatus}`)
      .join(';');
    const overrideKey = JSON.stringify(confirmations.missingRequiredOverrides.employment_status ?? null);
    return `${base}|empStatusSource:${sourceRule}|statusRules:[${statusRulesKey}]|override:${overrideKey}`;
  }

  const targetOverride =
    mapping.target !== 'none' && mapping.target !== 'first_name+last_name'
      ? confirmations.missingRequiredOverrides[mapping.target]
      : undefined;
  return targetOverride ? `${base}|override:${JSON.stringify(targetOverride)}` : base;
}

export interface ApprovalGateResult {
  allowed: boolean;
  reason?: string;
  ruleId?: string;
}

export function canApproveMapping(
  dataset: DatasetDefinition,
  mapping: ColumnMappingState,
  allMappings: ColumnMappingState[],
  confirmations?: ConfirmationsState
): ApprovalGateResult {
  if (mapping.target === 'none') {
    return {
      allowed: false,
      reason: 'Unmapped ("none") columns do not require target field approval.',
      ruleId: 'UNMAPPED_COLUMN',
    };
  }

  if (mapping.savedMappingNotApplied && !(confirmations && hasActiveDriftRule(mapping, confirmations))) {
    return {
      allowed: false,
      reason: `Saved mapping for "${mapping.sourceColumn}" is marked Not Applied due to MAPPING_DRIFT / VALUE_DOMAIN_MISMATCH. Create and apply a mapping rule first.`,
      ruleId: 'MAPPING_DRIFT',
    };
  }

  if (mapping.sourceColumn === 'Work State' && mapping.target === 'state') {
    return {
      allowed: false,
      reason: 'Work State is never used for residence state. Change Work State to "none" and use Home State.',
      ruleId: 'WORK_STATE_FORBIDDEN',
    };
  }

  if (
    dataset.id === 'northstar' &&
    mapping.sourceColumn === 'Base Pay' &&
    mapping.target === 'annual_salary' &&
    mapping.salaryTransformMode === 'raw_direct'
  ) {
    return {
      allowed: false,
      reason:
        'Cannot approve raw Base Pay -> annual_salary directly (contains hourly/weekly rates like 32.50). Switch to "via Pay Basis" mode.',
      ruleId: 'RAW_SALARY_APPROVAL_REJECTED',
    };
  }

  const duplicates = getDuplicateTargets(allMappings);
  if (duplicates.has(mapping.target)) {
    return {
      allowed: false,
      reason: `Target "${mapping.target}" is ambiguous because multiple source columns map to it.`,
      ruleId: 'AMBIGUOUS_TARGET_MAPPING',
    };
  }

  return { allowed: true };
}

export function isUnambiguousLowRisk(
  dataset: DatasetDefinition,
  mapping: ColumnMappingState,
  allMappings: ColumnMappingState[]
): boolean {
  if (mapping.target === 'none') return false;
  if (getRiskTier(mapping.target) !== 'low') return false;
  return canApproveMapping(dataset, mapping, allMappings).allowed;
}

export function approveMapping(
  dataset: DatasetDefinition,
  fileVersion: number,
  sourceColumn: string,
  mappings: ColumnMappingState[],
  confirmations: ConfirmationsState
): {
  mappings: ColumnMappingState[];
  approved: boolean;
  rejectionReason?: string;
  ruleId?: string;
} {
  const targetMapping = mappings.find((m) => m.sourceColumn === sourceColumn);
  if (!targetMapping) {
    return { mappings, approved: false, rejectionReason: 'Column not found.' };
  }

  const gate = canApproveMapping(dataset, targetMapping, mappings, confirmations);
  if (!gate.allowed) {
    return {
      mappings,
      approved: false,
      rejectionReason: gate.reason,
      ruleId: gate.ruleId,
    };
  }

  const fp = computeFieldFingerprint(dataset, fileVersion, targetMapping, mappings, confirmations);
  const next = mappings.map((m) =>
    m.sourceColumn === sourceColumn
      ? {
          ...m,
          approvalStatus: 'approved' as const,
          approvedFingerprint: fp,
          voidReason: undefined,
        }
      : m
  );
  return { mappings: next, approved: true };
}

export function bulkApproveLowRisk(
  dataset: DatasetDefinition,
  fileVersion: number,
  mappings: ColumnMappingState[],
  confirmations: ConfirmationsState
): {
  mappings: ColumnMappingState[];
  approvedColumns: string[];
  skippedColumns: string[];
} {
  const approvedColumns: string[] = [];
  const skippedColumns: string[] = [];

  const next = mappings.map((m) => {
    if (m.approvalStatus === 'approved') {
      return m;
    }
    if (!isUnambiguousLowRisk(dataset, m, mappings)) {
      if (m.target !== 'none') {
        skippedColumns.push(m.sourceColumn);
      }
      return m;
    }
    const fp = computeFieldFingerprint(dataset, fileVersion, m, mappings, confirmations);
    approvedColumns.push(m.sourceColumn);
    return {
      ...m,
      approvalStatus: 'approved' as const,
      approvedFingerprint: fp,
      voidReason: undefined,
    };
  });

  return { mappings: next, approvedColumns, skippedColumns };
}

export function reconcileApprovals(
  dataset: DatasetDefinition,
  fileVersion: number,
  mappings: ColumnMappingState[],
  confirmations: ConfirmationsState,
  voidReasonLabel: string
): {
  mappings: ColumnMappingState[];
  voidedColumns: string[];
} {
  const voidedColumns: string[] = [];

  const next = mappings.map((m) => {
    if (m.approvalStatus !== 'approved') return m;
    const expectedFp = computeFieldFingerprint(dataset, fileVersion, m, mappings, confirmations);
    if (m.approvedFingerprint !== expectedFp) {
      voidedColumns.push(m.sourceColumn);
      return {
        ...m,
        approvalStatus: 'voided' as const,
        approvedFingerprint: undefined,
        voidReason: voidReasonLabel,
      };
    }
    return m;
  });

  return { mappings: next, voidedColumns };
}

export function updateColumnMapping(
  dataset: DatasetDefinition,
  fileVersion: number,
  sourceColumn: string,
  newTarget: MappingTarget,
  newSalaryMode: SalaryTransformMode | undefined,
  mappings: ColumnMappingState[],
  confirmations: ConfirmationsState
): {
  mappings: ColumnMappingState[];
  voidedColumns: string[];
} {
  const updated = mappings.map((m) => {
    if (m.sourceColumn !== sourceColumn) return m;
    const nextHistory = [
      ...m.history,
      { target: m.target, salaryTransformMode: m.salaryTransformMode },
    ];
    const nextMode: SalaryTransformMode =
      newSalaryMode ??
      (dataset.id === 'northstar' && sourceColumn === 'Base Pay' && newTarget === 'annual_salary'
        ? m.salaryTransformMode
        : 'pay_basis_annualization');

    // If analyst explicitly edits a drifted saved mapping, clear the stale saved-mapping drift lock if changed away,
    // or re-check drift if still pointing to the drifted target
    let savedMappingNotApplied = m.savedMappingNotApplied;
    let driftReasons = m.driftReasons;
    if (m.isSavedMapping) {
      if (newTarget === 'none' || newTarget !== m.initialTarget) {
        savedMappingNotApplied = false;
        driftReasons = [];
      } else {
        const drift = checkSavedMappingDrift(dataset, sourceColumn, newTarget);
        savedMappingNotApplied = drift.notApplied;
        driftReasons = drift.reasons;
      }
    }

    return {
      ...m,
      target: newTarget,
      salaryTransformMode: nextMode,
      savedMappingNotApplied,
      driftReasons,
      history: nextHistory,
    };
  });

  return reconcileApprovals(
    dataset,
    fileVersion,
    updated,
    confirmations,
    `Mapping changed for "${sourceColumn}" (or upstream dependency)`
  );
}

export function undoColumnMapping(
  dataset: DatasetDefinition,
  fileVersion: number,
  sourceColumn: string,
  mappings: ColumnMappingState[],
  confirmations: ConfirmationsState
): {
  mappings: ColumnMappingState[];
  voidedColumns: string[];
  didUndo: boolean;
} {
  const target = mappings.find((m) => m.sourceColumn === sourceColumn);
  if (!target || target.history.length === 0) {
    return { mappings, voidedColumns: [], didUndo: false };
  }

  const prev = target.history[target.history.length - 1];
  const updated = mappings.map((m) => {
    if (m.sourceColumn !== sourceColumn) return m;
    let savedMappingNotApplied = false;
    let driftReasons: ReasonCode[] = [];
    if (m.isSavedMapping && prev.target === m.initialTarget) {
      const drift = checkSavedMappingDrift(dataset, sourceColumn, prev.target);
      savedMappingNotApplied = drift.notApplied;
      driftReasons = drift.reasons;
    }
    return {
      ...m,
      target: prev.target,
      salaryTransformMode: prev.salaryTransformMode,
      savedMappingNotApplied,
      driftReasons,
      history: m.history.slice(0, -1),
    };
  });

  const reconciled = reconcileApprovals(
    dataset,
    fileVersion,
    updated,
    confirmations,
    `Mapping undone for "${sourceColumn}"`
  );

  return { ...reconciled, didUndo: true };
}
