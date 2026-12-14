import { useState } from 'react';
import type { EventLogEntry } from '../types';

interface PanelEventLogProps {
  entries: EventLogEntry[];
}

export function PanelEventLog({ entries }: PanelEventLogProps) {
  const [expanded, setExpanded] = useState(false);
  const visible = expanded ? entries : entries.slice(0, 6);

  return (
    <section id="panel-f" className="panel" aria-label="Panel F: Event log (metadata only)">
      <div className="panel-header">
        <div>
          <h2>
            <span className="panel-step">F</span>
            Event Log (Metadata Only)
          </h2>
          <div className="inline-note">
            No cell values, names, DOBs, salaries, IDs, ZIPs, or Notes text
          </div>
        </div>
        {entries.length > 6 && (
          <button type="button" onClick={() => setExpanded((v) => !v)}>
            {expanded ? 'Show recent 6' : `Show all (${entries.length})`}
          </button>
        )}
      </div>

      <div className="table-wrap">
        <table className="data-table">
          <thead>
            <tr>
              <th>Time</th>
              <th>Decision</th>
              <th>Fields</th>
              <th>Rules</th>
              <th>R / B / E</th>
              <th>Metadata Note</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((e) => (
              <tr key={e.id}>
                <td className="mono" style={{ fontSize: 11.5 }}>
                  {e.timestamp.slice(11, 19)}
                </td>
                <td>
                  <span className="badge neutral">{e.decisionType}</span>
                </td>
                <td className="mono" style={{ fontSize: 11.5 }}>
                  {e.fieldNames.length > 0 ? e.fieldNames.join(', ') : '—'}
                </td>
                <td className="mono" style={{ fontSize: 11.5 }}>
                  {e.ruleIds.length > 0 ? e.ruleIds.join(', ') : '—'}
                </td>
                <td className="mono" style={{ fontSize: 11.5 }}>
                  {e.rowCounts.ready}/{e.rowCounts.blocked}/{e.rowCounts.excluded}
                </td>
                <td>{e.note}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
