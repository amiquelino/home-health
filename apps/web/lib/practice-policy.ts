import type { AccessPolicy } from '@medplum/fhirtypes';

// Plain data, no server-only import: the dev migration script (scripts/migrate-practices.ts)
// creates the same policy.

/** AccessPolicy has no identifier: the policy is found by this meta.tag (`_tag=system|code`). */
export const PRACTICE_POLICY_TAG = {
  system: 'https://homehealth.com.br/fhir/access-policy',
  code: 'practice-v1',
};

/**
 * Resource types a practice user works with, each limited to the practice's records. The
 * practice's Organization and Practitioners are read-only: profile, payment and team changes go
 * through app routes that check the session and write with the service client.
 */
const PRACTICE_RESOURCES: { resourceType: string; readonly?: boolean }[] = [
  { resourceType: 'Patient' },
  { resourceType: 'Appointment' },
  { resourceType: 'ClinicalImpression' },
  { resourceType: 'Task' },
  { resourceType: 'Communication' },
  { resourceType: 'AuditEvent' },
  { resourceType: 'Practitioner', readonly: true },
  { resourceType: 'Organization', readonly: true },
];

/** `%practice` is the practice Organization, from each membership's `access.parameter`. */
export function practicePolicy(): AccessPolicy {
  return {
    resourceType: 'AccessPolicy',
    name: 'Home Health practice',
    meta: { tag: [PRACTICE_POLICY_TAG] },
    resource: PRACTICE_RESOURCES.map(({ resourceType, readonly }) => ({
      resourceType,
      criteria: `${resourceType}?_compartment=%practice`,
      ...(readonly && { readonly }),
    })),
  };
}

/**
 * Payment provider settings live in a `Basic` with this code (lib/payment-settings.ts). Basic is
 * deliberately not in the policy, so no user request can read the provider key.
 */
export const PAYMENT_SETTINGS_CODE = {
  system: 'https://homehealth.com.br/fhir/CodeSystem/basic-kind',
  code: 'payment-settings',
};

/** True when a stored policy already grants exactly what `practicePolicy()` grants. */
export function isPolicyCurrent(stored: AccessPolicy): boolean {
  const rules = (p: AccessPolicy) =>
    JSON.stringify((p.resource ?? []).map((r) => [r.resourceType, r.criteria ?? '', !!r.readonly]));
  return rules(stored) === rules(practicePolicy());
}
