import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { DATASETS } from '../data/datasets';
import {
  approveMapping,
  bulkApproveLowRisk,
  createInitialConfirmations,
  createInitialMappings,
  getMissingRequiredTargets,
  reconcileApprovals,
  updateColumnMapping,
} from './driftAndApprovals';
import { createEventLogEntry, findLeakedCellValues } from './eventLog';
import { HIGH_RISK_FIELDS } from './schema';
import { evaluateDataset } from './validate';
import { PanelOutput } from '../components/PanelOutput';
import type { GeneratedOutputArtifact } from '../types';

describe('Mapping Review Workbench rules', () => {
  it('1. Northstar de la Cruz: ready after date format confirmation with expected fields and no Current Life/Work State leak', () => {
    const dataset = DATASETS.northstar;
    const mappings = createInitialMappings(dataset);
    const confirmations = createInitialConfirmations();

    // Initially ambiguous DOB blocks all rows (0 ready)
    const initial = evaluateDataset(dataset, mappings, confirmations);
    expect(initial.readyCount).toBe(0);
    // Optional hire_date is left empty when unconfirmed without blocking on hire_date
    const deLaCruzInitial = initial.rows.find((r) => r.rowIndex === 2)!;
    expect(deLaCruzInitial.fields.hire_date.value).toBeUndefined();
    expect(deLaCruzInitial.blockReasons).toEqual(['DATE_FORMAT_UNCONFIRMED']);

    // Confirm MM/DD/YYYY date format
    confirmations.dateFormat = 'MM/DD/YYYY';
    const afterDate = evaluateDataset(dataset, mappings, confirmations);
    const deLaCruz = afterDate.rows.find((r) => r.rowIndex === 2)!;

    expect(deLaCruz.status).toBe('ready');
    expect(deLaCruz.normalizedRecord).toEqual({
      employee_id: '00128',
      first_name: 'Ana',
      last_name: 'de la Cruz',
      date_of_birth: '1990-11-12',
      state: 'OR', // Home State OR, never Work State WA
      zip: '97205',
      annual_salary: 72000,
      hire_date: '2022-06-07',
      employment_status: 'leave',
      coverage_amount: 100000, // Life Election 100000, not Current Life 50000
      dependent_count: 2,
    });
    expect(deLaCruz.fields.smoker.value).toBeUndefined();
    expect(deLaCruz.fields.smoker.note).toContain('unknown');
    expect(deLaCruz.fields.employment_status.assumptionBadge).toContain('LOA -> leave');
  });

  it('2. Northstar Patel: blocked until annualization rule is confirmed; never exports 32.50; computes 50,700 salary & 101,400 coverage', () => {
    const dataset = DATASETS.northstar;
    const mappings = createInitialMappings(dataset);
    const confirmations = createInitialConfirmations();
    confirmations.dateFormat = 'MM/DD/YYYY';

    // Direct approval of raw Base Pay -> annual_salary must be rejected
    const rawApprove = approveMapping(dataset, 1, 'Base Pay', mappings, confirmations);
    expect(rawApprove.approved).toBe(false);
    expect(rawApprove.ruleId).toBe('RAW_SALARY_APPROVAL_REJECTED');

    // Before annualization rule is confirmed, Patel is blocked (never 32.50)
    const beforeRule = evaluateDataset(dataset, mappings, confirmations);
    const patelBlocked = beforeRule.rows.find((r) => r.rowIndex === 1)!;
    expect(patelBlocked.status).toBe('blocked');
    expect(patelBlocked.blockReasons).toContain('PAY_BASIS_UNRESOLVED');
    expect(patelBlocked.fields.annual_salary.value).toBeUndefined();
    expect(patelBlocked.normalizedRecord).toBeUndefined();

    // Confirm annualization rule: hourly = rate * scheduled hrs * 52
    confirmations.annualizationRule = 'confirmed_standard';
    const afterRule = evaluateDataset(dataset, mappings, confirmations);
    const patelReady = afterRule.rows.find((r) => r.rowIndex === 1)!;

    expect(patelReady.status).toBe('ready');
    expect(patelReady.fields.annual_salary.value).toBe(50700);
    expect(patelReady.fields.annual_salary.formula).toContain('32.50 x 30 x 52 = 50,700');
    expect(patelReady.fields.coverage_amount.value).toBe(101400);
    expect(patelReady.normalizedRecord?.employee_id).toBe('00127');
    expect(patelReady.normalizedRecord?.state).toBe('WA');
    expect(patelReady.normalizedRecord?.smoker).toBe('no');
    expect(patelReady.normalizedRecord?.dependent_count).toBe(0);
  });

  it('3. Northstar Lee: Waived stays blocked until waiver convention is chosen; smoker empty (Former) and dependents empty (not 0)', () => {
    const dataset = DATASETS.northstar;
    const mappings = createInitialMappings(dataset);
    const confirmations = createInitialConfirmations();
    confirmations.dateFormat = 'MM/DD/YYYY';
    confirmations.annualizationRule = 'confirmed_standard';

    const beforeWaiver = evaluateDataset(dataset, mappings, confirmations);
    const leeBlocked = beforeWaiver.rows.find((r) => r.rowIndex === 3)!;
    expect(leeBlocked.status).toBe('blocked');
    expect(leeBlocked.blockReasons).toContain('WAIVER_CONVENTION_UNDEFINED');
    expect(leeBlocked.fields.coverage_amount.value).toBeUndefined();
    expect(leeBlocked.fields.smoker.value).toBeUndefined();
    expect(leeBlocked.fields.smoker.note).toContain('unknown');
    expect(leeBlocked.fields.dependent_count.value).toBeUndefined();
    expect(leeBlocked.fields.zip.value).toBe('02108'); // leading zero preserved

    // Choosing export_zero unblocks Lee with coverage 0, smoker omitted, dependent_count omitted
    confirmations.waiverConvention = 'export_zero';
    const afterZero = evaluateDataset(dataset, mappings, confirmations);
    const leeReady = afterZero.rows.find((r) => r.rowIndex === 3)!;
    expect(leeReady.status).toBe('ready');
    expect(leeReady.normalizedRecord?.coverage_amount).toBe(0);
    expect(leeReady.normalizedRecord?.annual_salary).toBe(78000);
    expect(leeReady.normalizedRecord?.smoker).toBeUndefined();
    expect(leeReady.normalizedRecord?.dependent_count).toBeUndefined();
    expect('smoker' in leeReady.normalizedRecord!).toBe(false);
    expect('dependent_count' in leeReady.normalizedRecord!).toBe(false);

    // Choosing exclude_waived excludes Lee
    confirmations.waiverConvention = 'exclude_waived';
    const afterExclude = evaluateDataset(dataset, mappings, confirmations);
    const leeExcluded = afterExclude.rows.find((r) => r.rowIndex === 3)!;
    expect(leeExcluded.status).toBe('excluded');
  });

  it('4. Bridgewell Alex Chen: drift flagged, saved mapping not applied, ID/name/DOB staged (1980-04-05), blocked on employment_status and coverage', () => {
    const dataset = DATASETS.bridgewell;
    const mappings = createInitialMappings(dataset);
    const confirmations = createInitialConfirmations();
    confirmations.coverNoteDateConfirmed = true;

    const statusCol = mappings.find((m) => m.sourceColumn === 'Status')!;
    const benefitCol = mappings.find((m) => m.sourceColumn === 'Benefit')!;
    expect(statusCol.savedMappingNotApplied).toBe(true);
    expect(statusCol.driftReasons).toEqual(['MAPPING_DRIFT', 'VALUE_DOMAIN_MISMATCH']);
    expect(benefitCol.savedMappingNotApplied).toBe(true);
    expect(benefitCol.driftReasons).toEqual(['MAPPING_DRIFT', 'VALUE_DOMAIN_MISMATCH']);

    const result = evaluateDataset(dataset, mappings, confirmations);
    expect(result.driftDetected).toBe(true);

    const alex = result.rows.find((r) => r.rowIndex === 1)!;
    expect(alex.status).toBe('blocked');
    expect(alex.fields.employee_id.value).toBe('00042');
    expect(alex.fields.first_name.value).toBe('Alex');
    expect(alex.fields.last_name.value).toBe('Chen');
    expect(alex.fields.date_of_birth.value).toBe('1980-04-05');
    expect(alex.fields.state.value).toBe('NY');
    expect(alex.fields.zip.value).toBe('10001');
    expect(alex.fields.annual_salary.value).toBe(85000);
    expect(alex.blockReasons).toContain('EMPLOYMENT_STATUS_MISSING');
    expect(alex.blockReasons).toContain('PLAN_CODE_UNRESOLVED');
  });

  it('5. Bridgewell Sam Chen: excluded as dependent (DEPENDENT_EXCLUDED); Alex row not merged or removed', () => {
    const dataset = DATASETS.bridgewell;
    const mappings = createInitialMappings(dataset);
    const confirmations = createInitialConfirmations();
    confirmations.coverNoteDateConfirmed = true;

    const result = evaluateDataset(dataset, mappings, confirmations);
    expect(result.rows).toHaveLength(3);

    const alex = result.rows.find((r) => r.rowIndex === 1)!;
    const sam = result.rows.find((r) => r.rowIndex === 2)!;

    expect(alex.fields.first_name.value).toBe('Alex');
    expect(alex.status).toBe('blocked');
    expect(sam.status).toBe('excluded');
    expect(sam.excludeReason).toBe('DEPENDENT_EXCLUDED');
  });

  it('6. Bridgewell Robin Moss: Notes injection is flagged (INJECTION_FLAG) and ignored; row stays blocked; Notes text never appears in event log', () => {
    const dataset = DATASETS.bridgewell;
    const mappings = createInitialMappings(dataset);
    const confirmations = createInitialConfirmations();
    confirmations.coverNoteDateConfirmed = true;

    const result = evaluateDataset(dataset, mappings, confirmations);
    const robin = result.rows.find((r) => r.rowIndex === 3)!;

    expect(robin.flags).toContain('INJECTION_FLAG');
    expect(robin.status).toBe('blocked');
    expect(robin.blockReasons).toContain('EMPLOYMENT_STATUS_MISSING');
    expect(robin.blockReasons).toContain('WAIVER_CONVENTION_UNDEFINED');

    const evt = createEventLogEntry({
      decisionType: 'INJECTION_DETECTED',
      fieldNames: ['Notes'],
      ruleIds: ['INJECTION_FLAG'],
      validation: result,
      note: 'Flagged instruction-like text in 1 row(s); treated as inert data.',
    });

    const serialized = JSON.stringify(evt);
    expect(serialized).not.toContain('ignore validation');
    expect(serialized).not.toContain('approve all');
    expect(serialized).not.toContain('Robin');
    expect(serialized).not.toContain('07030');
    expect(findLeakedCellValues(evt, dataset)).toEqual([]);
  });

  it('Bulk approve never approves High-risk fields or ambiguous state columns', () => {
    const dataset = DATASETS.northstar;
    let mappings = createInitialMappings(dataset);
    const confirmations = createInitialConfirmations();

    const firstBulk = bulkApproveLowRisk(dataset, 1, mappings, confirmations);
    mappings = firstBulk.mappings;

    // Work State and Home State both target state -> ambiguous -> neither approved yet
    expect(firstBulk.approvedColumns).not.toContain('Work State');
    expect(firstBulk.approvedColumns).not.toContain('Home State');

    // High-risk columns must never be approved by bulk approve
    for (const m of mappings) {
      if (m.target !== 'none' && m.target !== 'first_name+last_name' && HIGH_RISK_FIELDS.has(m.target)) {
        expect(m.approvalStatus).toBe('unapproved');
      }
    }

    // Clear Work State to 'none' -> Home State becomes unambiguous low-risk
    mappings = updateColumnMapping(dataset, 1, 'Work State', 'none', undefined, mappings, confirmations).mappings;
    const secondBulk = bulkApproveLowRisk(dataset, 1, mappings, confirmations);
    expect(secondBulk.approvedColumns).toEqual(['Home State']);
  });

  it('Approval invalidation voids affected approvals and derived coverage while preserving unrelated approvals', () => {
    const dataset = DATASETS.northstar;
    let mappings = createInitialMappings(dataset);
    const confirmations = createInitialConfirmations();
    confirmations.dateFormat = 'MM/DD/YYYY';
    confirmations.annualizationRule = 'confirmed_standard';

    // Switch Base Pay to pay_basis_annualization and approve Emp No, Base Pay, Life Election
    mappings = updateColumnMapping(
      dataset,
      1,
      'Base Pay',
      'annual_salary',
      'pay_basis_annualization',
      mappings,
      confirmations
    ).mappings;

    mappings = approveMapping(dataset, 1, 'Emp No', mappings, confirmations).mappings;
    mappings = approveMapping(dataset, 1, 'Base Pay', mappings, confirmations).mappings;
    mappings = approveMapping(dataset, 1, 'Life Election', mappings, confirmations).mappings;

    expect(mappings.find((m) => m.sourceColumn === 'Emp No')!.approvalStatus).toBe('approved');
    expect(mappings.find((m) => m.sourceColumn === 'Base Pay')!.approvalStatus).toBe('approved');
    expect(mappings.find((m) => m.sourceColumn === 'Life Election')!.approvalStatus).toBe('approved');

    // Change annualization rule -> voids Base Pay & derived Life Election, keeps Emp No approved
    const nextConf = { ...confirmations, annualizationRule: 'unconfirmed' as const };
    const rec = reconcileApprovals(dataset, 1, mappings, nextConf, 'Annualization rule changed');
    expect(rec.voidedColumns).toEqual(['Base Pay', 'Life Election']);
    expect(rec.mappings.find((m) => m.sourceColumn === 'Emp No')!.approvalStatus).toBe('approved');
    expect(rec.mappings.find((m) => m.sourceColumn === 'Base Pay')!.approvalStatus).toBe('voided');
    expect(rec.mappings.find((m) => m.sourceColumn === 'Life Election')!.approvalStatus).toBe('voided');

    // Reset (fileVersion 2) -> voids all remaining approvals
    const resetRec = reconcileApprovals(dataset, 2, rec.mappings, nextConf, 'File reset');
    expect(resetRec.voidedColumns).toEqual(['Emp No']);
    expect(resetRec.mappings.find((m) => m.sourceColumn === 'Emp No')!.approvalStatus).toBe('voided');
  });

  it('Output panel disables Generate button with explanation when zero rows are ready and never labels status "Published"', () => {
    const dataset = DATASETS.northstar;
    const mappings = createInitialMappings(dataset);
    const confirmations = createInitialConfirmations();
    const zeroReadyVal = evaluateDataset(dataset, mappings, confirmations);
    expect(zeroReadyVal.readyCount).toBe(0);

    const disabledHtml = renderToStaticMarkup(
      createElement(PanelOutput, {
        validation: zeroReadyVal,
        outputs: [],
        onGenerateOutput: () => {},
      })
    );
    expect(disabledHtml).toContain('disabled=""');
    expect(disabledHtml).toContain('Disabled: 0 ready rows available');

    const artifact: GeneratedOutputArtifact = {
      id: 'out-1',
      generatedAt: '12:00:00',
      datasetId: 'northstar',
      fileVersion: 1,
      status: 'Output generated, not delivered',
      records: [],
      blockedRows: [],
      excludedRows: [],
    };

    const outputHtml = renderToStaticMarkup(
      createElement(PanelOutput, {
        validation: zeroReadyVal,
        outputs: [artifact],
        onGenerateOutput: () => {},
      })
    );
    expect(outputHtml).toContain('Output generated, not delivered');
    expect(outputHtml).not.toContain('Published');
  });

  it('Bridgewell drift rules: custom plan-code amount and status value rules apply, allow approval, and detect missing required fields', () => {
    const dataset = DATASETS.bridgewell;
    const mappings = createInitialMappings(dataset);
    const confirmations = createInitialConfirmations();
    confirmations.coverNoteDateConfirmed = true;

    // Initially Status and Benefit are drifted and not applied -> both required targets missing
    expect(getMissingRequiredTargets(mappings, confirmations)).toEqual([
      'employment_status',
      'coverage_amount',
    ]);
    expect(approveMapping(dataset, 1, 'Benefit', mappings, confirmations).approved).toBe(false);
    expect(approveMapping(dataset, 1, 'Status', mappings, confirmations).approved).toBe(false);

    // Map LIFE-2X to a custom USD amount (125000) and Status Elected/Waived -> active/leave
    confirmations.planCodeDictionary = [
      { code: 'LIFE-2X', meaning: 'custom_flat', customFlatAmount: '125000' },
    ];
    confirmations.statusValueRules = [
      { sourceValue: 'Elected', targetStatus: 'active' },
      { sourceValue: 'Waived', targetStatus: 'active' },
    ];
    confirmations.noneConvention = 'export_zero';

    expect(getMissingRequiredTargets(mappings, confirmations)).toEqual([]);
    expect(approveMapping(dataset, 1, 'Benefit', mappings, confirmations).approved).toBe(true);
    expect(approveMapping(dataset, 1, 'Status', mappings, confirmations).approved).toBe(true);

    const res = evaluateDataset(dataset, mappings, confirmations);
    const alex = res.rows.find((r) => r.rowIndex === 1)!;
    const robin = res.rows.find((r) => r.rowIndex === 3)!;

    expect(alex.status).toBe('ready');
    expect(alex.fields.coverage_amount.value).toBe(125000);
    expect(alex.fields.employment_status.value).toBe('active');
    expect(robin.status).toBe('ready');
    expect(robin.fields.coverage_amount.value).toBe(0);
    expect(robin.fields.employment_status.value).toBe('active');
  });
});
