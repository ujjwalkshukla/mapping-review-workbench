import { useState } from 'react';
import { CANONICAL_FIELDS } from '../rules/schema';
import type { EvaluatedRow } from '../types';

interface PanelRecordsProps {
  rows: EvaluatedRow[];
}

export function PanelRecords({ rows }: PanelRecordsProps) {
  const [showEmptyUnmapped, setShowEmptyUnmapped] = useState(false);

  return (
    <section id="panel-d" className="panel" aria-label="Panel D: Record status">
      <div className="panel-header">
        <h2>
          <span className="panel-step">D</span>
          Record Status &amp; Staged Preview
        </h2>
        <label className="inline-note" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
          <input
            type="checkbox"
            checked={showEmptyUnmapped}
            onChange={(e) => setShowEmptyUnmapped(e.target.checked)}
          />
          <span>Show unmapped/empty fields</span>
        </label>
      </div>

      <div className="records-grid">
        {rows.map((row) => {
          const primaryFields = CANONICAL_FIELDS.filter((fieldName) => {
            const f = row.fields[fieldName];
            if (showEmptyUnmapped) return true;
            return f.status === 'staged' || f.status === 'blocked';
          });

          const emptyOptionalNotes = CANONICAL_FIELDS.filter(
            (fieldName) => row.fields[fieldName].status === 'empty_optional'
          ).map((fieldName) => {
            const f = row.fields[fieldName];
            return `${fieldName}: ${f.note ?? 'empty'}`;
          });

          return (
            <div key={row.rowIndex} className={`record-card ${row.status}`}>
              <div className="record-card-header">
                <strong>{row.rowLabel}</strong>
                <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                  {row.flags.map((flag) => (
                    <span key={flag} className="badge warning">
                      {flag}
                    </span>
                  ))}
                  <span className={`badge ${row.status}`}>
                    {row.status === 'ready'
                      ? 'Ready'
                      : row.status === 'blocked'
                      ? 'Blocked'
                      : 'Excluded'}
                  </span>
                </div>
              </div>

              {row.status === 'blocked' && (
                <div className="reason-strip">
                  {row.blockReasons.map((r) => (
                    <span key={r} className="badge blocked">
                      {r}
                    </span>
                  ))}
                </div>
              )}

              {row.status === 'excluded' && (
                <div className="reason-strip">
                  <span className="badge excluded">{row.excludeReason}</span>
                </div>
              )}

              <div className="field-kv-grid">
                {primaryFields.map((fieldName) => {
                  const f = row.fields[fieldName];
                  return (
                    <div key={fieldName} className="field-kv-item">
                      <span className="field-name">{fieldName}</span>

                      {f.status === 'staged' && (
                        <>
                          <div className="field-val mono">
                            {f.displayValue}
                            {f.assumptionBadge && (
                              <span
                                className="badge assumption"
                                style={{ marginLeft: 5 }}
                                title={f.assumptionBadge}
                              >
                                Assumption
                              </span>
                            )}
                          </div>
                          {f.formula && <div className="field-formula">{f.formula}</div>}
                        </>
                      )}

                      {f.status === 'blocked' && (
                        <div className="inline-error" style={{ marginTop: 1 }}>
                          {f.blockReason}
                        </div>
                      )}

                      {f.status === 'empty_optional' && (
                        <div className="inline-note">empty ({f.note ?? 'blank'})</div>
                      )}

                      {f.status === 'not_mapped' && (
                        <div className="inline-note">—</div>
                      )}
                    </div>
                  );
                })}
              </div>

              {!showEmptyUnmapped && emptyOptionalNotes.length > 0 && (
                <div className="empty-summary">
                  <strong>Blank/unknown:</strong> {emptyOptionalNotes.join(' · ')}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
