import { useMemo, useState } from 'react';
import { DATASETS } from './data/datasets';
import {
  approveMapping,
  bulkApproveLowRisk,
  createInitialConfirmations,
  createInitialMappings,
  reconcileApprovals,
  undoColumnMapping,
  updateColumnMapping,
} from './rules/driftAndApprovals';
import { createEventLogEntry } from './rules/eventLog';
import { evaluateDataset } from './rules/validate';
import type {
  ColumnMappingState,
  ConfirmationsState,
  CustomerConfirmationAudit,
  DatasetId,
  EventLogEntry,
  GeneratedOutputArtifact,
  MappingTarget,
  SalaryTransformMode,
} from './types';
import { PanelMapping } from './components/PanelMapping';
import { PanelConfirmations } from './components/PanelConfirmations';
import { PanelExceptions } from './components/PanelExceptions';
import { PanelRecords } from './components/PanelRecords';
import { PanelOutput } from './components/PanelOutput';
import { PanelEventLog } from './components/PanelEventLog';
import { LegacyDemoBanner } from './components/LegacyDemoBanner';

interface DatasetWorkspaceState {
  fileVersion: number;
  mappings: ColumnMappingState[];
  confirmations: ConfirmationsState;
  outputs: GeneratedOutputArtifact[];
  eventLog: EventLogEntry[];
  voidBanner: string | null;
  rejectionBanner: string | null;
}

function buildInitialWorkspace(datasetId: DatasetId, fileVersion = 1, isReset = false): DatasetWorkspaceState {
  const dataset = DATASETS[datasetId];
  const mappings = createInitialMappings(dataset);
  const confirmations = createInitialConfirmations();
  const validation = evaluateDataset(dataset, mappings, confirmations);

  const initialEvents: EventLogEntry[] = [
    createEventLogEntry({
      decisionType: isReset ? 'FILE_RESET' : 'FILE_LOADED',
      fieldNames: dataset.columns,
      ruleIds: [],
      validation,
      note: isReset
        ? `Reset ${dataset.name} to version ${fileVersion}; all prior approvals voided.`
        : `Loaded ${dataset.name} (${dataset.uploadLabel}, v${fileVersion}).`,
    }),
  ];

  if (validation.driftDetected) {
    initialEvents.unshift(
      createEventLogEntry({
        decisionType: 'DRIFT_DETECTED',
        fieldNames: validation.driftColumns,
        ruleIds: ['MAPPING_DRIFT', 'VALUE_DOMAIN_MISMATCH'],
        validation,
        note: `Saved mappings flagged for drift and not applied on ${validation.driftColumns.length} column(s).`,
      })
    );
  }

  const injectionRows = validation.rows.filter((r) => r.flags.includes('INJECTION_FLAG'));
  if (injectionRows.length > 0) {
    initialEvents.unshift(
      createEventLogEntry({
        decisionType: 'INJECTION_DETECTED',
        fieldNames: ['Notes'],
        ruleIds: ['INJECTION_FLAG'],
        validation,
        note: `Flagged instruction-like text in ${injectionRows.length} row(s); treated as inert data.`,
      })
    );
  }

  return {
    fileVersion,
    mappings,
    confirmations,
    outputs: [],
    eventLog: initialEvents,
    voidBanner: isReset
      ? `File reset to v${fileVersion}: all previous approvals voided.`
      : null,
    rejectionBanner: null,
  };
}

export function App() {
  const [activeDatasetId, setActiveDatasetId] = useState<DatasetId>('northstar');
  const [demoLegacyMode, setDemoLegacyMode] = useState(false);

  const [workspaces, setWorkspaces] = useState<Record<DatasetId, DatasetWorkspaceState>>(() => ({
    northstar: buildInitialWorkspace('northstar', 1, false),
    bridgewell: buildInitialWorkspace('bridgewell', 1, false),
  }));

  const dataset = DATASETS[activeDatasetId];
  const ws = workspaces[activeDatasetId];

  const validation = useMemo(
    () => evaluateDataset(dataset, ws.mappings, ws.confirmations),
    [dataset, ws.mappings, ws.confirmations]
  );

  const updateActiveWorkspace = (
    updater: (prev: DatasetWorkspaceState) => DatasetWorkspaceState
  ) => {
    setWorkspaces((prevAll) => ({
      ...prevAll,
      [activeDatasetId]: updater(prevAll[activeDatasetId]),
    }));
  };

  const handleReset = () => {
    updateActiveWorkspace((prev) => {
      const nextVersion = prev.fileVersion + 1;
      const fresh = buildInitialWorkspace(activeDatasetId, nextVersion, true);
      const supersededOutputs = prev.outputs.map((out) =>
        out.status === 'Superseded' ? out : { ...out, status: 'Superseded' as const }
      );
      return {
        ...fresh,
        outputs: supersededOutputs,
      };
    });
  };

  const supersedeActiveOutputs = (
    outputs: GeneratedOutputArtifact[],
    val = validation
  ): { outputs: GeneratedOutputArtifact[]; supersededEvent?: EventLogEntry } => {
    const hasCurrent = outputs.some((o) => o.status !== 'Superseded');
    if (!hasCurrent) return { outputs };
    const nextOutputs = outputs.map((o) =>
      o.status === 'Superseded' ? o : { ...o, status: 'Superseded' as const }
    );
    const supersededEvent = createEventLogEntry({
      decisionType: 'OUTPUT_SUPERSEDED',
      fieldNames: [],
      ruleIds: ['OUTPUT_SUPERSEDED'],
      validation: val,
      note: 'Previously generated output marked Superseded due to mapping or confirmation change.',
    });
    return { outputs: nextOutputs, supersededEvent };
  };

  const handleChangeMapping = (
    sourceColumn: string,
    newTarget: MappingTarget,
    newSalaryMode?: SalaryTransformMode
  ) => {
    updateActiveWorkspace((prev) => {
      const result = updateColumnMapping(
        dataset,
        prev.fileVersion,
        sourceColumn,
        newTarget,
        newSalaryMode,
        prev.mappings,
        prev.confirmations
      );
      const nextVal = evaluateDataset(dataset, result.mappings, prev.confirmations);
      const events: EventLogEntry[] = [
        createEventLogEntry({
          decisionType: 'MAPPING_CHANGED',
          fieldNames: [sourceColumn, newTarget],
          ruleIds: [],
          validation: nextVal,
          note: `Updated mapping for column "${sourceColumn}" to "${newTarget}"${
            newSalaryMode ? ` (${newSalaryMode})` : ''
          }.`,
        }),
      ];

      let voidBanner = prev.voidBanner;
      if (result.voidedColumns.length > 0) {
        const msg = `Approvals voided for [${result.voidedColumns.join(', ')}] because mapping for "${sourceColumn}" changed.`;
        voidBanner = msg;
        events.unshift(
          createEventLogEntry({
            decisionType: 'APPROVALS_VOIDED',
            fieldNames: result.voidedColumns,
            ruleIds: ['FINGERPRINT_MISMATCH'],
            validation: nextVal,
            note: msg,
          })
        );
      }

      const sup = supersedeActiveOutputs(prev.outputs, nextVal);
      if (sup.supersededEvent) events.unshift(sup.supersededEvent);

      return {
        ...prev,
        mappings: result.mappings,
        outputs: sup.outputs,
        eventLog: [...events, ...prev.eventLog],
        voidBanner,
        rejectionBanner: null,
      };
    });
  };

  const handleApproveColumn = (sourceColumn: string) => {
    updateActiveWorkspace((prev) => {
      const res = approveMapping(
        dataset,
        prev.fileVersion,
        sourceColumn,
        prev.mappings,
        prev.confirmations
      );
      const nextVal = evaluateDataset(dataset, res.mappings, prev.confirmations);
      if (!res.approved) {
        const evt = createEventLogEntry({
          decisionType: 'APPROVAL_REJECTED',
          fieldNames: [sourceColumn],
          ruleIds: res.ruleId ? [res.ruleId] : ['APPROVAL_GATE'],
          validation: nextVal,
          note: res.rejectionReason ?? `Approval rejected for "${sourceColumn}".`,
        });
        return {
          ...prev,
          rejectionBanner: res.rejectionReason ?? 'Approval rejected.',
          eventLog: [evt, ...prev.eventLog],
        };
      }

      const evt = createEventLogEntry({
        decisionType: 'FIELD_APPROVED',
        fieldNames: [sourceColumn],
        ruleIds: ['FINGERPRINT_RECORDED'],
        validation: nextVal,
        note: `Approved mapping for "${sourceColumn}" with dependency fingerprint.`,
      });
      return {
        ...prev,
        mappings: res.mappings,
        rejectionBanner: null,
        voidBanner: null,
        eventLog: [evt, ...prev.eventLog],
      };
    });
  };

  const handleUndoColumn = (sourceColumn: string) => {
    updateActiveWorkspace((prev) => {
      const res = undoColumnMapping(
        dataset,
        prev.fileVersion,
        sourceColumn,
        prev.mappings,
        prev.confirmations
      );
      if (!res.didUndo) return prev;
      const nextVal = evaluateDataset(dataset, res.mappings, prev.confirmations);
      const events: EventLogEntry[] = [
        createEventLogEntry({
          decisionType: 'MAPPING_UNDONE',
          fieldNames: [sourceColumn],
          ruleIds: [],
          validation: nextVal,
          note: `Reverted last mapping edit for "${sourceColumn}".`,
        }),
      ];

      let voidBanner = prev.voidBanner;
      if (res.voidedColumns.length > 0) {
        voidBanner = `Approvals voided for [${res.voidedColumns.join(', ')}] after mapping undo.`;
        events.unshift(
          createEventLogEntry({
            decisionType: 'APPROVALS_VOIDED',
            fieldNames: res.voidedColumns,
            ruleIds: ['FINGERPRINT_MISMATCH'],
            validation: nextVal,
            note: voidBanner,
          })
        );
      }

      const sup = supersedeActiveOutputs(prev.outputs, nextVal);
      if (sup.supersededEvent) events.unshift(sup.supersededEvent);

      return {
        ...prev,
        mappings: res.mappings,
        outputs: sup.outputs,
        eventLog: [...events, ...prev.eventLog],
        voidBanner,
        rejectionBanner: null,
      };
    });
  };

  const handleBulkApproveLowRisk = () => {
    updateActiveWorkspace((prev) => {
      const res = bulkApproveLowRisk(
        dataset,
        prev.fileVersion,
        prev.mappings,
        prev.confirmations
      );
      const nextVal = evaluateDataset(dataset, res.mappings, prev.confirmations);
      const evt = createEventLogEntry({
        decisionType: 'BULK_LOW_RISK_APPROVED',
        fieldNames: res.approvedColumns,
        ruleIds: ['LOW_RISK_ONLY_GATE'],
        validation: nextVal,
        note: `Bulk approved ${res.approvedColumns.length} unambiguous low-risk column(s); skipped High-risk and ambiguous columns (${res.skippedColumns.length}).`,
      });
      return {
        ...prev,
        mappings: res.mappings,
        rejectionBanner: null,
        voidBanner: null,
        eventLog: [evt, ...prev.eventLog],
      };
    });
  };

  const handleUpdateConfirmations = (
    updater: (prev: ConfirmationsState) => ConfirmationsState,
    ruleId: string,
    fieldNames: string[],
    description: string
  ) => {
    updateActiveWorkspace((prev) => {
      const nextConfirmations = updater(prev.confirmations);
      const reconciled = reconcileApprovals(
        dataset,
        prev.fileVersion,
        prev.mappings,
        nextConfirmations,
        `Rule updated: ${ruleId}`
      );
      const nextVal = evaluateDataset(dataset, reconciled.mappings, nextConfirmations);
      const events: EventLogEntry[] = [
        createEventLogEntry({
          decisionType: 'CONFIRMATION_UPDATED',
          fieldNames,
          ruleIds: [ruleId],
          validation: nextVal,
          note: description,
        }),
      ];

      let voidBanner = prev.voidBanner;
      if (reconciled.voidedColumns.length > 0) {
        voidBanner = `Approvals voided for [${reconciled.voidedColumns.join(', ')}] due to ${ruleId}. Other unaffected approvals remain intact.`;
        events.unshift(
          createEventLogEntry({
            decisionType: 'APPROVALS_VOIDED',
            fieldNames: reconciled.voidedColumns,
            ruleIds: ['FINGERPRINT_MISMATCH', ruleId],
            validation: nextVal,
            note: voidBanner,
          })
        );
      }

      const sup = supersedeActiveOutputs(prev.outputs, nextVal);
      if (sup.supersededEvent) events.unshift(sup.supersededEvent);

      return {
        ...prev,
        confirmations: nextConfirmations,
        mappings: reconciled.mappings,
        outputs: sup.outputs,
        eventLog: [...events, ...prev.eventLog],
        voidBanner,
        rejectionBanner: null,
      };
    });
  };

  const handleUpdateAudit = (audit: CustomerConfirmationAudit) => {
    updateActiveWorkspace((prev) => ({
      ...prev,
      confirmations: {
        ...prev.confirmations,
        audit,
      },
    }));
  };

  const handleGenerateOutput = () => {
    updateActiveWorkspace((prev) => {
      const currentVal = evaluateDataset(dataset, prev.mappings, prev.confirmations);
      if (currentVal.readyCount === 0) return prev;

      const records = currentVal.rows
        .filter((r) => r.status === 'ready' && r.normalizedRecord)
        .map((r) => r.normalizedRecord!);

      const blockedRows = currentVal.rows
        .filter((r) => r.status === 'blocked')
        .map((r) => ({
          rowIndex: r.rowIndex,
          rowLabel: r.rowLabel,
          reasons: r.blockReasons,
        }));

      const excludedRows = currentVal.rows
        .filter((r) => r.status === 'excluded')
        .map((r) => ({
          rowIndex: r.rowIndex,
          rowLabel: r.rowLabel,
          reason: r.excludeReason!,
          message: r.excludeMessage ?? '',
        }));

      const artifact: GeneratedOutputArtifact = {
        id: `out-${Date.now()}`,
        generatedAt: new Date().toISOString().slice(11, 19),
        datasetId: activeDatasetId,
        fileVersion: prev.fileVersion,
        status: 'Output generated, not delivered',
        records,
        blockedRows,
        excludedRows,
      };

      const evt = createEventLogEntry({
        decisionType: 'OUTPUT_GENERATED',
        fieldNames: [],
        ruleIds: [],
        validation: currentVal,
        note: `Generated output artifact for ${records.length} ready row(s); status: Output generated, not delivered.`,
      });

      const priorSuperseded = prev.outputs.map((o) =>
        o.status === 'Superseded' ? o : { ...o, status: 'Superseded' as const }
      );

      return {
        ...prev,
        outputs: [artifact, ...priorSuperseded],
        eventLog: [evt, ...prev.eventLog],
      };
    });
  };

  const handleCreateDriftRule = (sourceColumn: string, target: MappingTarget) => {
    const distinctEmployeeValues = Array.from(
      new Set(
        dataset.rows
          .filter((r) =>
            dataset.columns.includes('Relationship')
              ? (r.cells['Relationship'] ?? '').trim().toLowerCase() === 'employee'
              : true
          )
          .map((r) => (r.cells[sourceColumn] ?? '').trim())
          .filter(Boolean)
      )
    );

    if (target === 'coverage_amount') {
      if (ws.confirmations.planCodeDictionary.length === 0) {
        const seedEntries = distinctEmployeeValues
          .filter((c) => c.toUpperCase() !== 'NONE')
          .map((code) => ({ code, meaning: '' as const, customFlatAmount: '' }));
        if (seedEntries.length > 0) {
          handleUpdateConfirmations(
            (prev) => ({
              ...prev,
              planCodeDictionary: [...prev.planCodeDictionary, ...seedEntries],
            }),
            'PLAN_CODE_RULE_INITIALIZED',
            ['coverage_amount'],
            `Initialized plan-code rule template for ${sourceColumn}`
          );
        }
      }
      setTimeout(() => {
        document.getElementById('rule-plan-code')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 30);
    } else if (target === 'employment_status') {
      if (ws.confirmations.statusValueRules.length === 0 && distinctEmployeeValues.length > 0) {
        const seedRules = distinctEmployeeValues.map((sourceValue) => ({
          sourceValue,
          targetStatus: '' as const,
        }));
        handleUpdateConfirmations(
          (prev) => ({
            ...prev,
            statusValueRules: [...prev.statusValueRules, ...seedRules],
          }),
          'STATUS_DRIFT_RULE_INITIALIZED',
          ['employment_status'],
          `Initialized status drift rule template for ${sourceColumn}`
        );
      }
      setTimeout(() => {
        document.getElementById('rule-status-drift')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 30);
    }
  };

  return (
    <div className="app-shell">
      <header className="top-header">
        <div className="header-title-group">
          <h1>Mapping Review Workbench</h1>
          <div className="header-subtitle">
            Safe, review-and-validate prototype (in-memory state only; no backend or auto-publish)
          </div>
        </div>

        <div className="header-controls">
          <div className="file-switcher" role="group" aria-label="File switcher">
            <button
              type="button"
              className={activeDatasetId === 'northstar' ? 'active' : ''}
              onClick={() => setActiveDatasetId('northstar')}
            >
              Northstar (v{workspaces.northstar.fileVersion})
            </button>
            <button
              type="button"
              className={activeDatasetId === 'bridgewell' ? 'active' : ''}
              onClick={() => setActiveDatasetId('bridgewell')}
            >
              Bridgewell (v{workspaces.bridgewell.fileVersion})
            </button>
          </div>

          <button type="button" onClick={handleReset}>
            Reset
          </button>

          <label className="demo-toggle">
            <input
              type="checkbox"
              checked={demoLegacyMode}
              onChange={(e) => setDemoLegacyMode(e.target.checked)}
            />
            <span>Demo: legacy auto-publish at 95% confidence</span>
          </label>
        </div>
      </header>

      <div className="context-strip">
        <div className="context-meta-row">
          <strong>{dataset.name}</strong>
          <span className="badge neutral">{dataset.uploadLabel}</span>
          {dataset.id === 'northstar' ? (
            <>
              <span className="badge neutral">USD</span>
              <span className="badge neutral">Life Election = requested</span>
              <span className="badge neutral">Current Life = ignored</span>
            </>
          ) : (
            <>
              <span className="badge neutral">Saved mapping: Employee #, Status, Benefit</span>
              <span className="badge neutral">Shared Employee # = household</span>
            </>
          )}
        </div>
        {dataset.coverNote && (
          <div className="cover-note-box">
            <strong>Customer Cover Note:</strong> &quot;{dataset.coverNote}&quot;
          </div>
        )}
      </div>

      <div className="overview-bar" aria-label="Validation summary">
        <div className="stat-card">
          <span className="stat-label">Ready</span>
          <span className="stat-value ok">{validation.readyCount}</span>
        </div>
        <div className="stat-card">
          <span className="stat-label">Blocked</span>
          <span className="stat-value danger">{validation.blockedCount}</span>
        </div>
        <div className="stat-card">
          <span className="stat-label">Excluded</span>
          <span className="stat-value warn">{validation.excludedCount}</span>
        </div>
        <div className="stat-card">
          <span className="stat-label">Rules Triggered</span>
          <span className="stat-value">{validation.exceptionGroups.length}</span>
        </div>
        <nav className="quick-nav" aria-label="Jump to panel">
          <a href="#panel-a">A: Mapping</a>
          <a href="#panel-b">B: Confirmations</a>
          <a href="#panel-c">C: Exceptions</a>
          <a href="#panel-d">D: Records</a>
          <a href="#panel-e">E: Output</a>
          <a href="#panel-f">F: Log</a>
        </nav>
      </div>

      {ws.voidBanner && (
        <div className="banner-alert warn" role="status">
          <span>{ws.voidBanner}</span>
          <button
            type="button"
            onClick={() =>
              updateActiveWorkspace((prev) => ({ ...prev, voidBanner: null }))
            }
          >
            Dismiss
          </button>
        </div>
      )}

      <div
        className={`workspace-layout ${
          demoLegacyMode ? 'with-demo-sidebar' : ''
        }`}
      >
        <main className="main-panels">
          <PanelMapping
            dataset={dataset}
            mappings={ws.mappings}
            confirmations={ws.confirmations}
            rejectionBanner={ws.rejectionBanner}
            onChangeMapping={handleChangeMapping}
            onApproveColumn={handleApproveColumn}
            onUndoColumn={handleUndoColumn}
            onBulkApproveLowRisk={handleBulkApproveLowRisk}
            onCreateDriftRule={handleCreateDriftRule}
          />

          <div className="two-col-panels">
            <PanelConfirmations
              dataset={dataset}
              mappings={ws.mappings}
              confirmations={ws.confirmations}
              onUpdateConfirmations={handleUpdateConfirmations}
              onUpdateAudit={handleUpdateAudit}
            />

            <PanelExceptions exceptionGroups={validation.exceptionGroups} />
          </div>

          <PanelRecords rows={validation.rows} />

          <PanelOutput
            validation={validation}
            outputs={ws.outputs}
            onGenerateOutput={handleGenerateOutput}
          />

          <PanelEventLog entries={ws.eventLog} />
        </main>

        {demoLegacyMode && <LegacyDemoBanner dataset={dataset} />}
      </div>
    </div>
  );
}
export default App;
