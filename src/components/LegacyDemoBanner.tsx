import { simulateLegacyAutoPublish } from '../rules/legacyComparison';
import type { DatasetDefinition } from '../types';

interface LegacyDemoBannerProps {
  dataset: DatasetDefinition;
}

export function LegacyDemoBanner({ dataset }: LegacyDemoBannerProps) {
  const sim = simulateLegacyAutoPublish(dataset, 0.95);

  return (
    <aside className="legacy-sidebar" aria-label="Legacy auto-publish comparison banner">
      <h2>Legacy 95% Auto-Publish Demo</h2>
      <p className="inline-note" style={{ margin: '0 0 8px 0', color: '#78350f' }}>
        Comparison only: what would ship immediately if confidence &ge; 0.95 auto-published.
      </p>

      <div style={{ fontSize: 11.5, marginBottom: 8 }}>
        <strong>Skipped (&lt; 0.95):</strong>{' '}
        {sim.skippedColumns.length > 0
          ? sim.skippedColumns.map((c) => `${c.sourceColumn} (${c.confidence.toFixed(2)})`).join(', ')
          : 'None'}
      </div>

      {sim.shippedRows.map((r) => (
        <div key={r.rowIndex} className="legacy-row-card">
          <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
            <strong>
              Row {r.rowIndex}: {r.summaryName}
            </strong>
            <span className="badge blocked">Auto-shipped</span>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginBottom: 6 }}>
            {Object.entries(r.shippedFields)
              .filter(([k]) =>
                ['annual_salary', 'state', 'employment_status', 'coverage_amount', 'date_of_birth'].includes(k)
              )
              .map(([k, v]) => (
                <span key={k} className="sample-chip">
                  {k}: {String(v ?? '—')}
                </span>
              ))}
          </div>

          <ul className="legacy-defects">
            {r.defects.map((d, idx) => (
              <li key={idx}>{d}</li>
            ))}
          </ul>
        </div>
      ))}
    </aside>
  );
}
