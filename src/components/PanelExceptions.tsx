import type { ExceptionGroup } from '../types';

interface PanelExceptionsProps {
  exceptionGroups: ExceptionGroup[];
}

export function PanelExceptions({ exceptionGroups }: PanelExceptionsProps) {
  return (
    <section id="panel-c" className="panel" aria-label="Panel C: Exceptions">
      <div className="panel-header">
        <h2>
          <span className="panel-step">C</span>
          Exceptions ({exceptionGroups.length})
        </h2>
        <span className="inline-note">Grouped by rule</span>
      </div>

      {exceptionGroups.length === 0 ? (
        <div className="badge ready">All clear &mdash; no active exceptions</div>
      ) : (
        <div className="exception-list">
          {exceptionGroups.map((group) => (
            <div key={group.reasonCode} className="exception-group">
              <div className="exception-group-header">
                <span
                  className={`badge ${
                    group.severity === 'block'
                      ? 'blocked'
                      : group.severity === 'exclude'
                      ? 'excluded'
                      : 'warning'
                  }`}
                >
                  {group.reasonCode}
                </span>
                <span className="inline-note">{group.items.length} affected</span>
              </div>

              <div className="exception-fix">
                <strong>Fix:</strong> {group.fixAction}
              </div>

              <div className="exception-rows-chips">
                {group.items.map((item, idx) => (
                  <span key={idx} className="row-chip" title={item.message}>
                    {item.rowLabel}
                    {item.field && item.field !== 'row' ? ` · ${item.field}` : ''}
                    {item.sourceColumn ? ` (${item.sourceColumn})` : ''}
                  </span>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
