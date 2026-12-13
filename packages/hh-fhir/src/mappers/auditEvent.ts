import type { AuditEvent } from '@medplum/fhirtypes';
import { HH_EXT } from '../extensions';
import { AUDIT_SUBTYPE_SYSTEM, AUDIT_TYPE_APPLICATION_ACTIVITY, type AuditSubtype } from '../codesystems/audit';

export interface BuildAuditEventParams {
  subtype: AuditSubtype;
  appointmentId: string;
  /** FHIR AuditEvent.outcome: '0' success (default), '4' minor failure. */
  outcome?: '0' | '4';
  /** Who decided the action — always 'rule' in this stage; the place the LLM step plugs into later. */
  decidedBy?: 'rule' | 'llm' | 'human';
  /** ISO datetime; defaults to now. Injectable so tests don't depend on the clock. */
  recorded?: string;
}

// No logged-in user originates these events (public link click or inbound webhook), so agent
// and source both point at this fixed, non-resolvable identity instead of a Practitioner/User.
const SYSTEM_AGENT_DISPLAY = 'Home Health app (automated)';

/**
 * Builds an LGPD-safe AuditEvent for the confirmation flow: references the Appointment and
 * records the outcome, never the message text, e-mail address, or token.
 */
export function buildAuditEvent(params: BuildAuditEventParams): AuditEvent {
  const { subtype, appointmentId, outcome = '0', decidedBy = 'rule', recorded = new Date().toISOString() } = params;

  return {
    resourceType: 'AuditEvent',
    type: {
      system: AUDIT_TYPE_APPLICATION_ACTIVITY.system,
      code: AUDIT_TYPE_APPLICATION_ACTIVITY.code,
      display: AUDIT_TYPE_APPLICATION_ACTIVITY.display,
    },
    subtype: [{ system: AUDIT_SUBTYPE_SYSTEM, code: subtype }],
    action: 'E',
    recorded,
    outcome,
    agent: [
      {
        requestor: true,
        who: { display: SYSTEM_AGENT_DISPLAY },
      },
    ],
    source: {
      observer: { display: SYSTEM_AGENT_DISPLAY },
    },
    entity: [
      {
        what: { reference: `Appointment/${appointmentId}` },
      },
    ],
    extension: [{ url: HH_EXT.DECIDED_BY, valueString: decidedBy }],
  };
}
