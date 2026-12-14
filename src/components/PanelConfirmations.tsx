import { getMissingRequiredTargets } from '../rules/driftAndApprovals';
import type {
  AnnualizationRuleConfirmation,
  CanonicalField,
  ColumnMappingState,
  ConfirmationsState,
  CustomerConfirmationAudit,
  DatasetDefinition,
  DateFormatConfirmation,
  EmploymentStatusSource,
  PlanCodeEntry,
  StatusValueRuleEntry,
  WaiverConventionConfirmation,
} from '../types';

interface PanelConfirmationsProps {
  dataset: DatasetDefinition;
  mappings: ColumnMappingState[];
  confirmations: ConfirmationsState;
  onUpdateConfirmations: (
    updater: (prev: ConfirmationsState) => ConfirmationsState,
    ruleId: string,
    fieldNames: string[],
    description: string
  ) => void;
  onUpdateAudit: (audit: CustomerConfirmationAudit) => void;
}

export function PanelConfirmations({
  dataset,
  mappings,
  confirmations,
  onUpdateConfirmations,
  onUpdateAudit,
}: PanelConfirmationsProps) {
  const datasetId = dataset.id;
  const missingRequired = getMissingRequiredTargets(mappings, confirmations);

  // Detect distinct plan codes in Benefit column (excluding dependent rows when Relationship exists)
  const benefitCol = mappings.find(
    (m) => m.target === 'coverage_amount' && m.savedMappingNotApplied
  );
  const detectedPlanCodes = benefitCol
    ? Array.from(
        new Set(
          dataset.rows
            .filter((r) =>
              dataset.columns.includes('Relationship')
                ? (r.cells['Relationship'] ?? '').trim().toLowerCase() === 'employee'
                : true
            )
            .map((r) => (r.cells[benefitCol.sourceColumn] ?? '').trim())
            .filter(Boolean)
        )
      )
    : [];

  const unmappedPlanCodes = detectedPlanCodes.filter(
    (code) =>
      !confirmations.planCodeDictionary.some(
        (e) => e.code.trim().toUpperCase() === code.toUpperCase()
      )
  );

  // Detect distinct status values on drifted Status column
  const driftedStatusCol = mappings.find(
    (m) => m.target === 'employment_status' && m.savedMappingNotApplied
  );
  const detectedStatusValues = driftedStatusCol
    ? Array.from(
        new Set(
          dataset.rows
            .filter((r) =>
              dataset.columns.includes('Relationship')
                ? (r.cells['Relationship'] ?? '').trim().toLowerCase() === 'employee'
                : true
            )
            .map((r) => (r.cells[driftedStatusCol.sourceColumn] ?? '').trim())
            .filter(Boolean)
        )
      )
    : [];

  const unmappedStatusValues = detectedStatusValues.filter(
    (val) =>
      !confirmations.statusValueRules.some(
        (r) => r.sourceValue.trim().toLowerCase() === val.toLowerCase()
      )
  );

  const handleAddPlanCode = (code = 'LIFE-2X', meaning: PlanCodeEntry['meaning'] = 'custom_flat', customFlatAmount = '') => {
    onUpdateConfirmations(
      (prev) => ({
        ...prev,
        planCodeDictionary: [
          ...prev.planCodeDictionary,
          { code, meaning, customFlatAmount },
        ],
      }),
      'PLAN_CODE_DICTIONARY_UPDATED',
      ['coverage_amount'],
      `Added plan-code mapping rule for ${code}`
    );
  };

  const handlePlanCodeChange = (idx: number, patch: Partial<PlanCodeEntry>) => {
    onUpdateConfirmations(
      (prev) => ({
        ...prev,
        planCodeDictionary: prev.planCodeDictionary.map((item, i) =>
          i === idx ? { ...item, ...patch } : item
        ),
      }),
      'PLAN_CODE_DICTIONARY_UPDATED',
      ['coverage_amount'],
      'Updated plan-code dictionary entry'
    );
  };

  const handleRemovePlanCode = (idx: number) => {
    onUpdateConfirmations(
      (prev) => ({
        ...prev,
        planCodeDictionary: prev.planCodeDictionary.filter((_, i) => i !== idx),
      }),
      'PLAN_CODE_DICTIONARY_UPDATED',
      ['coverage_amount'],
      'Removed plan-code dictionary entry'
    );
  };

  const handleAddStatusRule = (
    sourceValue = 'Elected',
    targetStatus: StatusValueRuleEntry['targetStatus'] = 'active'
  ) => {
    onUpdateConfirmations(
      (prev) => ({
        ...prev,
        statusValueRules: [
          ...prev.statusValueRules,
          { sourceValue, targetStatus },
        ],
      }),
      'STATUS_DRIFT_RULE_UPDATED',
      ['employment_status'],
      `Added status mapping rule for ${sourceValue}`
    );
  };

  const handleStatusRuleChange = (idx: number, patch: Partial<StatusValueRuleEntry>) => {
    onUpdateConfirmations(
      (prev) => ({
        ...prev,
        statusValueRules: prev.statusValueRules.map((item, i) =>
          i === idx ? { ...item, ...patch } : item
        ),
      }),
      'STATUS_DRIFT_RULE_UPDATED',
      ['employment_status'],
      'Updated status drift rule'
    );
  };

  const handleRemoveStatusRule = (idx: number) => {
    onUpdateConfirmations(
      (prev) => ({
        ...prev,
        statusValueRules: prev.statusValueRules.filter((_, i) => i !== idx),
      }),
      'STATUS_DRIFT_RULE_UPDATED',
      ['employment_status'],
      'Removed status drift rule'
    );
  };

  const handleMissingFieldOverride = (
    field: CanonicalField,
    mode: 'not_provided' | 'confirmed_value',
    value: string
  ) => {
    onUpdateConfirmations(
      (prev) => ({
        ...prev,
        missingRequiredOverrides: {
          ...prev.missingRequiredOverrides,
          [field]: { mode, value },
        },
      }),
      'MISSING_REQUIRED_FIELD_RULE',
      [field],
      `Updated fallback value rule for missing required field ${field}`
    );
  };

  // Other missing required fields (employment_status has its dedicated card in Bridgewell,
  // or shows here when unmapped on Northstar or when any other required field is unmapped)
  const genericMissingFields = missingRequired.filter(
    (f) => !(datasetId === 'bridgewell' && f === 'employment_status')
  );

  return (
    <section id="panel-b" className="panel" aria-label="Panel B: Customer confirmations">
      <div className="panel-header">
        <h2>
          <span className="panel-step">B</span>
          Customer Confirmations &amp; Drift Rules
        </h2>
        <span className="inline-note">Edits void only affected approvals</span>
      </div>

      {datasetId === 'northstar' ? (
        <div className="confirmations-grid">
          <div className="confirm-card">
            <h3>Date Format</h3>
            <div className="radio-group">
              {(
                [
                  ['unconfirmed', 'Unconfirmed (blocks ambiguous DOB)'],
                  ['MM/DD/YYYY', 'MM/DD/YYYY'],
                  ['DD/MM/YYYY', 'DD/MM/YYYY'],
                ] as Array<[DateFormatConfirmation, string]>
              ).map(([val, label]) => (
                <label key={val}>
                  <input
                    type="radio"
                    name="ns-date-format"
                    checked={confirmations.dateFormat === val}
                    onChange={() =>
                      onUpdateConfirmations(
                        (prev) => ({ ...prev, dateFormat: val }),
                        'DATE_FORMAT_CONFIRMED',
                        ['date_of_birth', 'hire_date'],
                        `Northstar date format set to ${val}`
                      )
                    }
                  />
                  <span>{label}</span>
                </label>
              ))}
            </div>
          </div>

          <div className="confirm-card">
            <h3>Annualization Policy</h3>
            <div className="radio-group">
              {(
                [
                  ['unconfirmed', 'Unconfirmed (blocks Hourly/Weekly)'],
                  ['confirmed_standard', 'Hourly: rate × hrs × 52 | Weekly: rate × 52'],
                ] as Array<[AnnualizationRuleConfirmation, string]>
              ).map(([val, label]) => (
                <label key={val}>
                  <input
                    type="radio"
                    name="ns-annual-rule"
                    checked={confirmations.annualizationRule === val}
                    onChange={() =>
                      onUpdateConfirmations(
                        (prev) => ({ ...prev, annualizationRule: val }),
                        'ANNUALIZATION_RULE_CONFIRMED',
                        ['annual_salary', 'coverage_amount'],
                        `Northstar annualization rule set to ${val}`
                      )
                    }
                  />
                  <span>{label}</span>
                </label>
              ))}
            </div>
          </div>

          <div className="confirm-card">
            <h3>Waiver Convention</h3>
            <div className="radio-group">
              {(
                [
                  ['unconfirmed', 'Unconfirmed (blocks Waived)'],
                  ['exclude_waived', 'Exclude waived rows'],
                  ['export_zero', 'Export coverage 0'],
                ] as Array<[WaiverConventionConfirmation, string]>
              ).map(([val, label]) => (
                <label key={val}>
                  <input
                    type="radio"
                    name="ns-waiver-conv"
                    checked={confirmations.waiverConvention === val}
                    onChange={() =>
                      onUpdateConfirmations(
                        (prev) => ({ ...prev, waiverConvention: val }),
                        'WAIVER_CONVENTION_CONFIRMED',
                        ['coverage_amount'],
                        `Northstar waiver convention set to ${val}`
                      )
                    }
                  />
                  <span>{label}</span>
                </label>
              ))}
            </div>
          </div>
        </div>
      ) : (
        <div className="confirmations-grid">
          <div className="confirm-card">
            <h3>Employment Status Source</h3>
            <select
              aria-label="Bridgewell employment status source"
              value={confirmations.employmentStatusSource}
              onChange={(e) => {
                const val = e.target.value as EmploymentStatusSource;
                onUpdateConfirmations(
                  (prev) => ({ ...prev, employmentStatusSource: val }),
                  'EMPLOYMENT_STATUS_SOURCE_UPDATED',
                  ['employment_status'],
                  `Bridgewell employment status source set to ${val}`
                );
              }}
              style={{ width: '100%' }}
            >
              <option value="not_provided">Not provided (blocks rows)</option>
              <option value="assume_active_confirmed">HR confirmed: assume active</option>
            </select>
            <div className="inline-note" style={{ marginTop: 4 }}>
              Or create a Status value rule below if Status implies employment status.
            </div>
          </div>

          <div className="confirm-card">
            <h3>NONE &amp; Date Cover Note</h3>
            <div className="radio-group" style={{ marginBottom: 8 }}>
              {(
                [
                  ['unconfirmed', 'NONE unconfirmed'],
                  ['exclude_waived', 'Exclude NONE rows'],
                  ['export_zero', 'Export coverage 0'],
                ] as Array<[WaiverConventionConfirmation, string]>
              ).map(([val, label]) => (
                <label key={val}>
                  <input
                    type="radio"
                    name="bw-none-conv"
                    checked={confirmations.noneConvention === val}
                    onChange={() =>
                      onUpdateConfirmations(
                        (prev) => ({ ...prev, noneConvention: val }),
                        'NONE_CONVENTION_CONFIRMED',
                        ['coverage_amount'],
                        `Bridgewell NONE convention set to ${val}`
                      )
                    }
                  />
                  <span>{label}</span>
                </label>
              ))}
            </div>

            <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer', fontSize: 12.5 }}>
              <input
                type="checkbox"
                checked={confirmations.coverNoteDateConfirmed}
                onChange={(e) => {
                  const checked = e.target.checked;
                  onUpdateConfirmations(
                    (prev) => ({ ...prev, coverNoteDateConfirmed: checked }),
                    'COVER_NOTE_DATE_CONFIRMED',
                    ['date_of_birth'],
                    `Cover note date format confirmed by analyst: ${checked}`
                  );
                }}
              />
              <span>Cover note date format confirmed (MM/DD/YYYY)</span>
            </label>
          </div>

          <div id="rule-plan-code" className="confirm-card" style={{ gridColumn: '1 / -1' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6, flexWrap: 'wrap', gap: 6 }}>
              <h3 style={{ margin: 0 }}>Plan-Code Dictionary (Benefit &rarr; coverage_amount)</h3>
              <button type="button" onClick={() => handleAddPlanCode('LIFE-2X', '2x_salary', '')}>
                + Add plan code
              </button>
            </div>

            {unmappedPlanCodes.length > 0 && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, marginBottom: 8, alignItems: 'center' }}>
                <span className="inline-note">Detected in file:</span>
                {unmappedPlanCodes.map((code) => (
                  <button
                    key={code}
                    type="button"
                    onClick={() =>
                      handleAddPlanCode(
                        code,
                        code.toUpperCase() === 'NONE' ? 'none_waived' : 'custom_flat',
                        code.toUpperCase() === 'NONE' ? '0' : '50000'
                      )
                    }
                  >
                    + Map {code}
                  </button>
                ))}
              </div>
            )}

            {confirmations.planCodeDictionary.length === 0 ? (
              <div className="inline-note">Empty by default (blocks unresolved plan codes).</div>
            ) : (
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Plan Code</th>
                    <th>Rule / Amount</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {confirmations.planCodeDictionary.map((entry, idx) => (
                    <tr key={idx}>
                      <td>
                        <input
                          type="text"
                          value={entry.code}
                          aria-label={`Plan code ${idx + 1}`}
                          onChange={(e) => handlePlanCodeChange(idx, { code: e.target.value })}
                          style={{ width: 100 }}
                        />
                      </td>
                      <td>
                        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                          <select
                            aria-label={`Plan code meaning ${idx + 1}`}
                            value={entry.meaning}
                            onChange={(e) =>
                              handlePlanCodeChange(idx, {
                                meaning: e.target.value as PlanCodeEntry['meaning'],
                              })
                            }
                          >
                            <option value="">-- select --</option>
                            <option value="custom_flat">Flat USD ($)</option>
                            <option value="2x_salary">2x salary</option>
                            <option value="1x_salary">1x salary</option>
                            <option value="flat_25000">Flat $25,000</option>
                            <option value="flat_50000">Flat $50,000</option>
                            <option value="none_waived">NONE / Waived</option>
                          </select>

                          {entry.meaning === 'custom_flat' && (
                            <input
                              type="text"
                              aria-label={`Custom USD amount for ${entry.code}`}
                              placeholder="USD e.g. 100000"
                              value={entry.customFlatAmount ?? ''}
                              onChange={(e) =>
                                handlePlanCodeChange(idx, { customFlatAmount: e.target.value })
                              }
                              style={{ width: 115 }}
                            />
                          )}
                        </div>
                      </td>
                      <td>
                        <button type="button" className="ghost" onClick={() => handleRemovePlanCode(idx)}>
                          Remove
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          {driftedStatusCol && (
            <div id="rule-status-drift" className="confirm-card" style={{ gridColumn: '1 / -1' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6, flexWrap: 'wrap', gap: 6 }}>
                <h3 style={{ margin: 0 }}>Status Drift Rule (Status &rarr; employment_status)</h3>
                <button type="button" onClick={() => handleAddStatusRule('Elected', 'active')}>
                  + Add status rule
                </button>
              </div>

              {unmappedStatusValues.length > 0 && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, marginBottom: 8, alignItems: 'center' }}>
                  <span className="inline-note">Detected values:</span>
                  {unmappedStatusValues.map((val) => (
                    <button
                      key={val}
                      type="button"
                      onClick={() => handleAddStatusRule(val, 'active')}
                    >
                      + Map &quot;{val}&quot;
                    </button>
                  ))}
                </div>
              )}

              {confirmations.statusValueRules.length === 0 ? (
                <div className="inline-note">
                  No custom rule defined (saved Status mapping remains Not Applied).
                </div>
              ) : (
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Source Value</th>
                      <th>Target employment_status</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {confirmations.statusValueRules.map((rule, idx) => (
                      <tr key={idx}>
                        <td>
                          <input
                            type="text"
                            aria-label={`Status source value ${idx + 1}`}
                            value={rule.sourceValue}
                            onChange={(e) =>
                              handleStatusRuleChange(idx, { sourceValue: e.target.value })
                            }
                            style={{ width: 110 }}
                          />
                        </td>
                        <td>
                          <select
                            aria-label={`Target status ${idx + 1}`}
                            value={rule.targetStatus}
                            onChange={(e) =>
                              handleStatusRuleChange(idx, {
                                targetStatus: e.target.value as StatusValueRuleEntry['targetStatus'],
                              })
                            }
                          >
                            <option value="">-- select --</option>
                            <option value="active">active</option>
                            <option value="leave">leave</option>
                            <option value="terminated">terminated</option>
                            <option value="inactive">inactive</option>
                          </select>
                        </td>
                        <td>
                          <button type="button" className="ghost" onClick={() => handleRemoveStatusRule(idx)}>
                            Remove
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          )}
        </div>
      )}

      {genericMissingFields.length > 0 && (
        <div
          id="missing-required-fields"
          className="confirm-card"
          style={{ marginTop: 10, borderColor: '#f59e0b', background: '#fffbeb' }}
        >
          <h3 style={{ color: '#92400e', marginBottom: 6 }}>
            Missing Required Target Fields (Provide Value or Leave Blocked)
          </h3>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {genericMissingFields.map((field) => {
              const current = confirmations.missingRequiredOverrides[field] ?? {
                mode: 'not_provided' as const,
                value: '',
              };
              return (
                <div
                  key={field}
                  style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}
                >
                  <span className="badge blocked">{field}</span>
                  <select
                    aria-label={`Missing field source for ${field}`}
                    value={current.mode}
                    onChange={(e) =>
                      handleMissingFieldOverride(
                        field,
                        e.target.value as 'not_provided' | 'confirmed_value',
                        current.value ||
                          (field === 'employment_status' ? 'active' : '')
                      )
                    }
                  >
                    <option value="not_provided">Not provided (blocks rows)</option>
                    <option value="confirmed_value">Provide confirmed value</option>
                  </select>

                  {current.mode === 'confirmed_value' &&
                    (field === 'employment_status' ? (
                      <select
                        aria-label={`Confirmed value for ${field}`}
                        value={current.value || 'active'}
                        onChange={(e) =>
                          handleMissingFieldOverride(field, 'confirmed_value', e.target.value)
                        }
                      >
                        <option value="active">active</option>
                        <option value="leave">leave</option>
                        <option value="terminated">terminated</option>
                        <option value="inactive">inactive</option>
                      </select>
                    ) : (
                      <input
                        type="text"
                        aria-label={`Confirmed value for ${field}`}
                        placeholder={`Enter ${field}...`}
                        value={current.value}
                        onChange={(e) =>
                          handleMissingFieldOverride(field, 'confirmed_value', e.target.value)
                        }
                        style={{ width: 160 }}
                      />
                    ))}
                </div>
              );
            })}
          </div>
        </div>
      )}

      <div className="audit-row">
        <label>
          Who:
          <input
            type="text"
            placeholder="Analyst / HR"
            value={confirmations.audit.who}
            onChange={(e) => onUpdateAudit({ ...confirmations.audit, who: e.target.value })}
            style={{ width: 115 }}
          />
        </label>
        <label>
          Source:
          <input
            type="text"
            placeholder="Email / Call"
            value={confirmations.audit.source}
            onChange={(e) => onUpdateAudit({ ...confirmations.audit, source: e.target.value })}
            style={{ width: 110 }}
          />
        </label>
        <label>
          Time:
          <input
            type="text"
            placeholder="YYYY-MM-DD HH:MM"
            value={confirmations.audit.timestamp}
            onChange={(e) => onUpdateAudit({ ...confirmations.audit, timestamp: e.target.value })}
            style={{ width: 130 }}
          />
        </label>
        <button
          type="button"
          onClick={() =>
            onUpdateAudit({
              ...confirmations.audit,
              timestamp: new Date().toISOString().slice(0, 16).replace('T', ' '),
            })
          }
        >
          Stamp
        </button>
      </div>
    </section>
  );
}
