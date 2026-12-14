import { useState } from 'react';
import type {
  CanonicalField,
  ColumnMappingState,
  ConfirmationsState,
  DatasetDefinition,
  MappingTarget,
  SalaryTransformMode,
} from '../types';
import { getRiskTier, TARGET_OPTIONS } from '../rules/schema';
import {
  getMissingRequiredTargets,
  hasActiveDriftRule,
  isUnambiguousLowRisk,
} from '../rules/driftAndApprovals';

interface PanelMappingProps {
  dataset: DatasetDefinition;
  mappings: ColumnMappingState[];
  confirmations: ConfirmationsState;
  rejectionBanner: string | null;
  onChangeMapping: (
    sourceColumn: string,
    target: MappingTarget,
    salaryMode?: SalaryTransformMode
  ) => void;
  onApproveColumn: (sourceColumn: string) => void;
  onUndoColumn: (sourceColumn: string) => void;
  onBulkApproveLowRisk: () => void;
  onCreateDriftRule: (sourceColumn: string, target: MappingTarget) => void;
}

export function PanelMapping({
  dataset,
  mappings,
  confirmations,
  rejectionBanner,
  onChangeMapping,
  onApproveColumn,
  onUndoColumn,
  onBulkApproveLowRisk,
  onCreateDriftRule,
}: PanelMappingProps) {
  const [filterMode, setFilterMode] = useState<'all' | 'attention'>('all');

  const bulkEligibleCount = mappings.filter(
    (m) => isUnambiguousLowRisk(dataset, m, mappings) && m.approvalStatus !== 'approved'
  ).length;

  const missingRequired: CanonicalField[] = getMissingRequiredTargets(mappings, confirmations);

  const needsAttention = (m: ColumnMappingState) => {
    if (m.savedMappingNotApplied && !hasActiveDriftRule(m, confirmations)) return true;
    if (m.sourceColumn === 'Work State' && m.target === 'state') return true;
    if (m.target === 'none') return false;
    return m.approvalStatus !== 'approved' || getRiskTier(m.target) === 'high';
  };

  const visibleMappings =
    filterMode === 'all' ? mappings : mappings.filter(needsAttention);

  const attentionCount = mappings.filter(needsAttention).length;

  return (
    <section id="panel-a" className="panel" aria-label="Panel A: Mapping review">
      <div className="panel-header">
        <div>
          <h2>
            <span className="panel-step">A</span>
            Mapping Review
          </h2>
          <div className="inline-note">
            Confidence scores hidden &middot; High-risk fields require explicit review
          </div>
        </div>

        <div className="actions-cell">
          <div className="filter-pills" role="group" aria-label="Filter columns">
            <button
              type="button"
              className={filterMode === 'all' ? 'active' : ''}
              onClick={() => setFilterMode('all')}
            >
              All ({mappings.length})
            </button>
            <button
              type="button"
              className={filterMode === 'attention' ? 'active' : ''}
              onClick={() => setFilterMode('attention')}
            >
              Needs attention ({attentionCount})
            </button>
          </div>

          <button
            type="button"
            onClick={onBulkApproveLowRisk}
            disabled={bulkEligibleCount === 0}
            title="Approves only unambiguous low-risk columns; never approves High-risk or conflicting columns"
          >
            Bulk approve low-risk ({bulkEligibleCount})
          </button>
        </div>
      </div>

      {rejectionBanner && (
        <div className="banner-alert danger" role="alert">
          <span>{rejectionBanner}</span>
        </div>
      )}

      <div className="table-wrap">
        <table className="data-table">
          <thead>
            <tr>
              <th>Source Column</th>
              <th>Target Mapping</th>
              <th>Samples</th>
              <th>Risk</th>
              <th>Status &amp; Actions</th>
            </tr>
          </thead>
          <tbody>
            {visibleMappings.map((m) => {
              const risk = getRiskTier(m.target);
              const samples = dataset.rows.slice(0, 3).map((r) => r.cells[m.sourceColumn] ?? '');
              const isBasePay = dataset.id === 'northstar' && m.sourceColumn === 'Base Pay';
              const isWorkStateConflict = m.sourceColumn === 'Work State' && m.target === 'state';
              const duplicateCount =
                m.target === 'none'
                  ? 0
                  : mappings.filter((other) => other.target === m.target).length;
              const driftResolvedByRule = hasActiveDriftRule(m, confirmations);

              return (
                <tr key={m.sourceColumn}>
                  <td>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      <strong>{m.sourceColumn}</strong>
                      {m.isSavedMapping && (
                        <span className="badge neutral" title="Saved mapping from last month">
                          Saved
                        </span>
                      )}
                    </div>
                  </td>

                  <td>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                      <select
                        aria-label={`Target field for ${m.sourceColumn}`}
                        value={m.target}
                        onChange={(e) =>
                          onChangeMapping(m.sourceColumn, e.target.value as MappingTarget)
                        }
                      >
                        {TARGET_OPTIONS.map((opt) => (
                          <option key={opt} value={opt}>
                            {opt}
                          </option>
                        ))}
                      </select>

                      {isBasePay && m.target === 'annual_salary' && (
                        <select
                          aria-label="Base Pay transformation mode"
                          value={m.salaryTransformMode}
                          onChange={(e) =>
                            onChangeMapping(
                              m.sourceColumn,
                              m.target,
                              e.target.value as SalaryTransformMode
                            )
                          }
                        >
                          <option value="raw_direct">Raw copy (blocked)</option>
                          <option value="pay_basis_annualization">Via Pay Basis</option>
                        </select>
                      )}
                    </div>

                    {m.savedMappingNotApplied && !driftResolvedByRule && (
                      <div className="inline-error">
                        Not applied ({m.driftReasons.join(' + ')})
                      </div>
                    )}

                    {m.savedMappingNotApplied && driftResolvedByRule && (
                      <div className="inline-note" style={{ color: '#15803d', fontWeight: 500, marginTop: 3 }}>
                        Drifted &mdash; rule created &amp; applied in Panel B
                      </div>
                    )}

                    {isWorkStateConflict && (
                      <div className="inline-error">
                        Work State ignored for residence state &mdash; set to &quot;none&quot;
                      </div>
                    )}

                    {!isWorkStateConflict && duplicateCount > 1 && (
                      <div className="inline-error">
                        Duplicate target ({duplicateCount} columns)
                      </div>
                    )}
                  </td>

                  <td>
                    <div className="sample-list">
                      {samples.map((s, idx) => (
                        <span key={idx} className="sample-chip">
                          {s === '' ? '—' : s}
                        </span>
                      ))}
                    </div>
                  </td>

                  <td>
                    {m.target === 'none' ? (
                      <span className="badge neutral">Unmapped</span>
                    ) : (
                      <span className={`badge ${risk}`}>
                        {risk === 'high' ? 'High' : 'Low'}
                      </span>
                    )}
                  </td>

                  <td>
                    <div className="actions-cell">
                      {m.approvalStatus === 'approved' && (
                        <span className="badge approved">Approved</span>
                      )}
                      {m.approvalStatus === 'voided' && (
                        <span className="badge voided">Voided</span>
                      )}
                      {m.approvalStatus === 'unapproved' && m.target !== 'none' && (
                        <span className="badge neutral">Pending</span>
                      )}

                      {m.savedMappingNotApplied && (
                        <button
                          type="button"
                          onClick={() => onCreateDriftRule(m.sourceColumn, m.target)}
                          title="Create or edit a value-mapping rule for this drifted column"
                        >
                          {driftResolvedByRule ? 'Edit rule' : '+ Create rule'}
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => onApproveColumn(m.sourceColumn)}
                        disabled={m.target === 'none' || m.approvalStatus === 'approved'}
                      >
                        Approve
                      </button>

                      {m.history.length > 0 && (
                        <button
                          type="button"
                          className="ghost"
                          onClick={() => onUndoColumn(m.sourceColumn)}
                        >
                          Undo
                        </button>
                      )}
                    </div>

                    {m.voidReason && <div className="inline-error">{m.voidReason}</div>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {missingRequired.length > 0 && (
        <div
          className="banner-alert warn"
          style={{ marginTop: 12, marginBottom: 0 }}
          role="status"
        >
          <div>
            <strong>Missing required target fields:</strong>{' '}
            {missingRequired.map((f) => (
              <span key={f} className="badge blocked" style={{ marginRight: 5 }}>
                {f}
              </span>
            ))}
            <span className="inline-note" style={{ color: '#78350f' }}>
              No active column mapped. Provide a value or create a rule in Panel B.
            </span>
          </div>
          <a href="#panel-b" style={{ fontSize: 12, fontWeight: 600, color: '#92400e' }}>
            Provide value &rarr;
          </a>
        </div>
      )}
    </section>
  );
}
