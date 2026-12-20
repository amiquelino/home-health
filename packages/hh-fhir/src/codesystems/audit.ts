/**
 * `AuditEvent.subtype` values for the appointment-confirmation flow. R4 `AuditEvent` has no
 * `identifier`, so these entries can't be deduplicated with a conditional create — they're an
 * append-only trail, not a lock.
 */
export const AUDIT_SUBTYPE_SYSTEM = 'https://homehealth.com.br/fhir/CodeSystem/audit-event-subtype';

export type AuditSubtype =
  | 'reminder-sent'
  | 'reply-received'
  | 'confirmed'
  | 'already-confirmed'
  | 'reschedule-requested'
  | 'review-flagged'
  | 'handed-off'
  | 'staff-resolved'
  | 'intent-unknown'
  | 'not-pending';

// DICOM Application Activity — a standard code, not invented, used for every AuditEvent.type
// in this flow. `subtype` is where the app-specific detail (above) lives.
export const AUDIT_TYPE_APPLICATION_ACTIVITY = {
  system: 'http://dicom.nema.org/resources/ontology/DCM',
  code: '110100',
  display: 'Application Activity',
} as const;
