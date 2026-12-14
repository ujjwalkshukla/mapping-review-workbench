import type { CanonicalField, MappingTarget, RiskTier } from '../types';

export const CANONICAL_FIELDS: CanonicalField[] = [
  'employee_id',
  'first_name',
  'last_name',
  'date_of_birth',
  'state',
  'zip',
  'annual_salary',
  'hire_date',
  'employment_status',
  'coverage_amount',
  'smoker',
  'dependent_count',
];

export const REQUIRED_FIELDS: CanonicalField[] = [
  'employee_id',
  'first_name',
  'last_name',
  'date_of_birth',
  'employment_status',
  'coverage_amount',
];

export const HIGH_RISK_FIELDS = new Set<CanonicalField>([
  'annual_salary',
  'coverage_amount',
  'date_of_birth',
  'employment_status',
]);

export const TARGET_OPTIONS: MappingTarget[] = [
  'none',
  'employee_id',
  'first_name',
  'last_name',
  'first_name+last_name',
  'date_of_birth',
  'state',
  'zip',
  'annual_salary',
  'hire_date',
  'employment_status',
  'coverage_amount',
  'smoker',
  'dependent_count',
];

export function getRiskTier(target: MappingTarget): RiskTier {
  if (target === 'none' || target === 'first_name+last_name') {
    return 'low';
  }
  return HIGH_RISK_FIELDS.has(target) ? 'high' : 'low';
}

export const ALLOWED_EMPLOYMENT_STATUSES = new Set<string>([
  'active',
  'loa',
  'leave',
  'terminated',
  'retired',
  'inactive',
  'on leave',
  'full-time',
  'part-time',
]);
