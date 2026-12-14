import { useState } from 'react';
import type { GeneratedOutputArtifact, ValidationResult } from '../types';

interface PanelOutputProps {
  validation: ValidationResult;
  outputs: GeneratedOutputArtifact[];
  onGenerateOutput: () => void;
}

export function PanelOutput({
  validation,
  outputs,
  onGenerateOutput,
}: PanelOutputProps) {
  const [confirmModalOpen, setConfirmModalOpen] = useState(false);

  const totalRows = validation.rows.length;
  const zeroReady = validation.readyCount === 0;
  const hasPartialRows = validation.blockedCount > 0 || validation.excludedCount > 0;

  const handleClickGenerate = () => {
    if (zeroReady) return;
    if (hasPartialRows) {
      setConfirmModalOpen(true);
    } else {
      onGenerateOutput();
    }
  };

  return (
    <section id="panel-e" className="panel" aria-label="Panel E: Output">
      <div className="panel-header">
        <div>
          <h2>
            <span className="panel-step">E</span>
            Output
          </h2>
          <div className="inline-note">
            Ready: {validation.readyCount} &middot; Blocked: {validation.blockedCount} &middot; Excluded:{' '}
            {validation.excludedCount}
          </div>
        </div>
        <button
          type="button"
          className="primary"
          disabled={zeroReady}
          onClick={handleClickGenerate}
        >
          Generate output for ready rows
        </button>
      </div>

      {zeroReady && (
        <div className="inline-error">
          Disabled: 0 ready rows available. Resolve blocking exceptions above before generating output.
        </div>
      )}

      {outputs.map((out) => (
        <div
          key={out.id}
          className={`output-card ${out.status === 'Superseded' ? 'superseded' : ''}`}
        >
          <div className="record-card-header">
            <div>
              <strong>Output Status: </strong>
              <span
                className={`badge ${
                  out.status === 'Superseded' ? 'voided' : 'ready'
                }`}
              >
                {out.status}
              </span>
              <span className="inline-note" style={{ marginLeft: 8 }}>
                {out.datasetId} (v{out.fileVersion}) at {out.generatedAt}
              </span>
            </div>
            <span className="inline-note">{out.records.length} record(s)</span>
          </div>

          <pre className="json-preview">{JSON.stringify(out.records, null, 2)}</pre>

          {out.blockedRows.length > 0 && (
            <div style={{ marginTop: 8 }}>
              <strong style={{ fontSize: 12 }}>Blocked rows (not included):</strong>
              <ul className="exception-items">
                {out.blockedRows.map((b) => (
                  <li key={b.rowIndex}>
                    {b.rowLabel}: {b.reasons.join(', ')}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {out.excludedRows.length > 0 && (
            <div style={{ marginTop: 8 }}>
              <strong style={{ fontSize: 12 }}>Excluded rows (not included):</strong>
              <ul className="exception-items">
                {out.excludedRows.map((ex) => (
                  <li key={ex.rowIndex}>
                    {ex.rowLabel}: {ex.reason} — {ex.message}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      ))}

      {confirmModalOpen && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Confirm partial output generation">
          <div className="modal-dialog">
            <h3>Confirm Partial Output Generation</h3>
            <p>
              <strong>
                {validation.readyCount} of {totalRows} rows ready; {validation.blockedCount} blocked;{' '}
                {validation.excludedCount} excluded.
              </strong>
            </p>
            <p className="inline-note">
              Only ready rows will be written to the generated output preview. Blocked and excluded rows will be listed separately with reasons. Output will remain marked &quot;Output generated, not delivered&quot;.
            </p>
            <div className="modal-actions">
              <button type="button" onClick={() => setConfirmModalOpen(false)}>
                Cancel
              </button>
              <button
                type="button"
                className="primary"
                onClick={() => {
                  setConfirmModalOpen(false);
                  onGenerateOutput();
                }}
              >
                Confirm &amp; Generate
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
