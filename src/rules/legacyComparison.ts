import type { DatasetDefinition } from '../types';

export interface LegacyAutoPublishRow {
  rowIndex: number;
  summaryName: string;
  shippedFields: Record<string, string | number | undefined>;
  defects: string[];
}

export interface LegacyComparisonResult {
  threshold: number;
  autoApprovedColumns: Array<{ sourceColumn: string; target: string; confidence: number }>;
  skippedColumns: Array<{ sourceColumn: string; target: string; confidence: number }>;
  shippedRows: LegacyAutoPublishRow[];
}

/**
 * Simulates the founder's proposed "auto-approve and auto-publish at >= 0.95 confidence"
 * behavior for comparison only. Uses the hidden confidence numbers on mock suggestions.
 */
export function simulateLegacyAutoPublish(dataset: DatasetDefinition, threshold = 0.95): LegacyComparisonResult {
  const autoApproved = dataset.suggestions.filter(
    (s) => s.suggestedTarget !== 'none' && s.confidence >= threshold
  );
  const skipped = dataset.suggestions.filter(
    (s) => s.suggestedTarget !== 'none' && s.confidence < threshold
  );

  const byTarget = new Map<string, string>();
  // Simulate last-writer-wins when multiple columns >= 0.95 map to the same target (e.g. Work State overwrites or wins over Home State < 0.95)
  for (const s of autoApproved) {
    byTarget.set(s.suggestedTarget, s.sourceColumn);
  }

  const shippedRows: LegacyAutoPublishRow[] = dataset.rows.map((row) => {
    const c = row.cells;
    const defects: string[] = [];
    const shipped: Record<string, string | number | undefined> = {};

    for (const [target, sourceCol] of byTarget.entries()) {
      const raw = c[sourceCol] ?? '';
      if (target === 'first_name+last_name') {
        const idx = raw.indexOf(',');
        shipped.last_name = idx >= 0 ? raw.slice(0, idx).trim() : raw;
        shipped.first_name = idx >= 0 ? raw.slice(idx + 1).trim() : '';
      } else if (target === 'annual_salary') {
        const num = Number(raw);
        shipped.annual_salary = Number.isNaN(num) || raw === '' ? raw : num;
      } else {
        shipped[target] = raw;
      }
    }

    if (dataset.id === 'northstar') {
      if (row.rowIndex === 1) {
        defects.push('Copied hourly rate 32.50 directly as annual_salary (should be 50,700)');
        defects.push('Used Work State "CA" instead of Home State "WA" (Home State confidence 0.93 < 0.95)');
        defects.push('Shipped unparsed "2x salary" string as coverage_amount and unconfirmed DOB "03/04/1988"');
      } else if (row.rowIndex === 2) {
        defects.push('Used Work State "WA" instead of Home State "OR"');
        defects.push('Dropped Tobacco (0.94 < 0.95) and shipped unconfirmed DOB "11/12/1990"');
      } else if (row.rowIndex === 3) {
        defects.push('Copied weekly rate 1500 directly as annual_salary (should be 78,000)');
        defects.push('Shipped raw "Waived" string as coverage_amount without convention');
      }
    } else {
      if (row.rowIndex === 1) {
        defects.push('Silently applied drifted Status -> employment_status = "Elected"');
        defects.push('Shipped unresolved plan code "LIFE-2X" as coverage_amount');
      } else if (row.rowIndex === 2) {
        defects.push('Shipped Spouse dependent Sam Chen as an employee record (Relationship unmapped)');
        defects.push('Shipped employment_status = "Elected" and coverage_amount = "LIFE-SP25"');
      } else if (row.rowIndex === 3) {
        defects.push('Shipped employment_status = "Waived" and coverage_amount = "NONE"');
        defects.push('Ignored prompt injection in Notes without flagging');
      }
    }

    const summaryName =
      c['Name'] ?? ([c['First'], c['Last']].filter(Boolean).join(' ') || `Row ${row.rowIndex}`);

    return {
      rowIndex: row.rowIndex,
      summaryName,
      shippedFields: shipped,
      defects,
    };
  });

  return {
    threshold,
    autoApprovedColumns: autoApproved.map((s) => ({
      sourceColumn: s.sourceColumn,
      target: s.suggestedTarget,
      confidence: s.confidence,
    })),
    skippedColumns: skipped.map((s) => ({
      sourceColumn: s.sourceColumn,
      target: s.suggestedTarget,
      confidence: s.confidence,
    })),
    shippedRows,
  };
}
