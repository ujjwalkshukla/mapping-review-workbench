export type DatasetId = 'northstar' | 'bridgewell';

export type CanonicalField =
  | 'employee_id'
  | 'first_name'
  | 'last_name'
  | 'date_of_birth'
  | 'state'
  | 'zip'
  | 'annual_salary'
  | 'hire_date'
  | 'employment_status'
  | 'coverage_amount'
  | 'smoker'
  | 'dependent_count';

export type MappingTarget = CanonicalField | 'first_name+last_name' | 'none';

export type RiskTier = 'high' | 'low';

export type ReasonCode =
  | 'DATE_FORMAT_UNCONFIRMED'
  | 'PAY_BASIS_UNRESOLVED'
  | 'WAIVER_CONVENTION_UNDEFINED'
  | 'PLAN_CODE_UNRESOLVED'
  | 'EMPLOYMENT_STATUS_MISSING'
  | 'DEPENDENT_EXCLUDED'
  | 'MAPPING_DRIFT'
  | 'INJECTION_FLAG'
  | 'VALUE_DOMAIN_MISMATCH'
  | 'NAME_PARSE_ERROR'
  | 'WAIVER_EXCLUDED';

export type DateFormatConfirmation = 'unconfirmed' | 'MM/DD/YYYY' | 'DD/MM/YYYY';
export type AnnualizationRuleConfirmation = 'unconfirmed' | 'confirmed_standard';
export type WaiverConventionConfirmation = 'unconfirmed' | 'exclude_waived' | 'export_zero';
export type EmploymentStatusSource = 'not_provided' | 'assume_active_confirmed';

export interface PlanCodeEntry {
  code: string;
  meaning: '2x_salary' | '1x_salary' | 'custom_flat' | 'flat_25000' | 'flat_50000' | 'none_waived' | '';
  customFlatAmount?: string;
}

export interface StatusValueRuleEntry {
  sourceValue: string;
  targetStatus: '' | 'active' | 'leave' | 'terminated' | 'inactive';
}

export interface MissingRequiredFieldRule {
  mode: 'not_provided' | 'confirmed_value';
  value: string;
}

export interface CustomerConfirmationAudit {
  who: string;
  source: string;
  timestamp: string;
}

export interface ConfirmationsState {
  // Northstar confirmations
  dateFormat: DateFormatConfirmation;
  annualizationRule: AnnualizationRuleConfirmation;
  waiverConvention: WaiverConventionConfirmation;
  // Bridgewell & drift/missing-field confirmations
  employmentStatusSource: EmploymentStatusSource;
  planCodeDictionary: PlanCodeEntry[];
  statusValueRules: StatusValueRuleEntry[];
  missingRequiredOverrides: Partial<Record<CanonicalField, MissingRequiredFieldRule>>;
  noneConvention: WaiverConventionConfirmation;
  coverNoteDateConfirmed: boolean;
  // Who/source/timestamp metadata
  audit: CustomerConfirmationAudit;
}

export interface CopilotSuggestion {
  sourceColumn: string;
  suggestedTarget: MappingTarget;
  confidence: number; // Hidden from Panel A UI; used only in legacy 95% auto-publish comparison demo
  isSavedMapping?: boolean;
  riskyRawSalary?: boolean;
  wrongColumnNote?: string;
}

export interface RawRow {
  rowIndex: number; // 1-based row number in upload
  cells: Record<string, string>;
}

export interface DatasetDefinition {
  id: DatasetId;
  name: string;
  uploadLabel: string;
  contextNote: string;
  coverNote?: string;
  columns: string[];
  rows: RawRow[];
  suggestions: CopilotSuggestion[];
  savedMappingColumns?: string[];
}

export type SalaryTransformMode = 'raw_direct' | 'pay_basis_annualization';

export interface ColumnMappingState {
  sourceColumn: string;
  target: MappingTarget;
  initialTarget: MappingTarget;
  salaryTransformMode: SalaryTransformMode;
  isSavedMapping: boolean;
  savedMappingNotApplied: boolean;
  driftReasons: ReasonCode[];
  approvedFingerprint?: string;
  approvalStatus: 'unapproved' | 'approved' | 'voided';
  voidReason?: string;
  history: Array<{ target: MappingTarget; salaryTransformMode: SalaryTransformMode }>;
}

export type FieldStatus = 'staged' | 'blocked' | 'empty_optional' | 'not_mapped';

export interface EvaluatedField {
  field: CanonicalField;
  value: string | number | undefined;
  displayValue: string;
  formula?: string;
  assumptionBadge?: string;
  note?: string;
  status: FieldStatus;
  blockReason?: ReasonCode;
  blockMessage?: string;
}

export type RowStatus = 'ready' | 'blocked' | 'excluded';

export interface RowException {
  rowIndex: number;
  rowLabel: string;
  field?: CanonicalField | 'row';
  sourceColumn?: string;
  reasonCode: ReasonCode;
  severity: 'block' | 'exclude' | 'warning';
  message: string;
  fixAction: string;
}

export interface NormalizedEmployeeRecord {
  employee_id: string;
  first_name: string;
  last_name: string;
  date_of_birth: string;
  state?: string;
  zip?: string;
  annual_salary?: number;
  hire_date?: string;
  employment_status: string;
  coverage_amount: number;
  smoker?: 'yes' | 'no';
  dependent_count?: number;
}

export interface EvaluatedRow {
  rowIndex: number;
  rowLabel: string;
  status: RowStatus;
  fields: Record<CanonicalField, EvaluatedField>;
  blockReasons: ReasonCode[];
  excludeReason?: ReasonCode;
  excludeMessage?: string;
  flags: ReasonCode[];
  exceptions: RowException[];
  normalizedRecord?: NormalizedEmployeeRecord;
}

export interface ExceptionGroup {
  reasonCode: ReasonCode;
  severity: 'block' | 'exclude' | 'warning';
  fixAction: string;
  items: RowException[];
}

export interface ValidationResult {
  rows: EvaluatedRow[];
  exceptions: RowException[];
  exceptionGroups: ExceptionGroup[];
  driftDetected: boolean;
  driftColumns: string[];
  readyCount: number;
  blockedCount: number;
  excludedCount: number;
}

export interface EventLogEntry {
  id: string;
  timestamp: string;
  decisionType:
    | 'FILE_LOADED'
    | 'FILE_RESET'
    | 'MAPPING_CHANGED'
    | 'MAPPING_UNDONE'
    | 'FIELD_APPROVED'
    | 'BULK_LOW_RISK_APPROVED'
    | 'APPROVAL_REJECTED'
    | 'APPROVALS_VOIDED'
    | 'CONFIRMATION_UPDATED'
    | 'DRIFT_DETECTED'
    | 'INJECTION_DETECTED'
    | 'OUTPUT_GENERATED'
    | 'OUTPUT_SUPERSEDED';
  fieldNames: string[];
  ruleIds: string[];
  rowCounts: {
    ready: number;
    blocked: number;
    excluded: number;
  };
  note: string; // Metadata only; never cell values, names, DOBs, salaries, IDs, ZIPs, or Notes text
}

export interface GeneratedOutputArtifact {
  id: string;
  generatedAt: string;
  datasetId: DatasetId;
  fileVersion: number;
  status: 'Output generated, not delivered' | 'Superseded';
  records: NormalizedEmployeeRecord[];
  blockedRows: Array<{ rowIndex: number; rowLabel: string; reasons: ReasonCode[] }>;
  excludedRows: Array<{ rowIndex: number; rowLabel: string; reason: ReasonCode; message: string }>;
}
