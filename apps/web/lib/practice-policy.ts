import type { AccessPolicy } from '@medplum/fhirtypes';

// Plain data, no server-only import: the dev migration script (scripts/migrate-practices.ts)
// creates the same policy.

/** AccessPolicy has no identifier: the policy is found by this meta.tag (`_tag=system|code`). */
export const PRACTICE_POLICY_TAG = {
  system: 'https://homehealth.com.br/fhir/access-policy',
  code: 'practice-v1',
};

/** Resource types a practice user works with. Every rule is limited to the practice's records. */
const PRACTICE_RESOURCE_TYPES = [
  'Patient',
  'Appointment',
  'ClinicalImpression',
  'Task',
  'Communication',
  'AuditEvent',
  'Practitioner',
  'Organization',
] as const;

/** `%practice` is the practice Organization, from each membership's `access.parameter`. */
export function practicePolicy(): AccessPolicy {
  return {
    resourceType: 'AccessPolicy',
    name: 'Home Health practice',
    meta: { tag: [PRACTICE_POLICY_TAG] },
    resource: PRACTICE_RESOURCE_TYPES.map((resourceType) => ({
      resourceType,
      criteria: `${resourceType}?_compartment=%practice`,
    })),
  };
}
