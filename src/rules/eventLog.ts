import type { DatasetDefinition, EventLogEntry, ValidationResult } from '../types';

let logCounter = 0;

export function createEventLogEntry(params: {
  decisionType: EventLogEntry['decisionType'];
  fieldNames?: string[];
  ruleIds?: string[];
  validation: ValidationResult;
  note: string;
  timestamp?: string;
}): EventLogEntry {
  logCounter += 1;
  return {
    id: `evt-${Date.now()}-${logCounter}`,
    timestamp: params.timestamp ?? new Date().toISOString(),
    decisionType: params.decisionType,
    fieldNames: params.fieldNames ?? [],
    ruleIds: params.ruleIds ?? [],
    rowCounts: {
      ready: params.validation.readyCount,
      blocked: params.validation.blockedCount,
      excluded: params.validation.excludedCount,
    },
    note: params.note,
  };
}

/**
 * Checks whether an event log entry accidentally leaks any cell value from a dataset
 * (excluding short single-letter or generic tokens like "N", "0", "2" that aren't meaningful PII/cell strings,
 * and specifically checking all multi-char cell values, names, DOBs, salaries, IDs, ZIPs, and Notes text).
 */
export function findLeakedCellValues(entry: EventLogEntry, dataset: DatasetDefinition): string[] {
  const serialized = JSON.stringify(entry).toLowerCase();
  const leaked: string[] = [];

  for (const row of dataset.rows) {
    for (const [col, val] of Object.entries(row.cells)) {
      const trimmed = val.trim();
      if (!trimmed) continue;
      // Check all values of length >= 3, or full Notes/ID/ZIP/DOB/Salary/Name strings
      if (
        trimmed.length >= 3 ||
        col === 'Emp No' ||
        col === 'Employee #' ||
        col === 'ZIP' ||
        col === 'Notes'
      ) {
        // Avoid false positives on generic schema/rule words like "active" or "waived" or "annual" or "hourly" or "weekly"
        const genericWords = new Set(['active', 'waived', 'annual', 'hourly', 'weekly', 'employee', 'spouse', 'former', 'none', 'elected']);
        if (genericWords.has(trimmed.toLowerCase())) continue;
        if (serialized.includes(trimmed.toLowerCase())) {
          leaked.push(`${col}:${trimmed}`);
        }
      }
    }
  }

  return leaked;
}
