import type { Communication } from '@medplum/fhirtypes';

/** Longer replies are cut: staff need what the patient asked, not a full forwarded thread. */
export const MAX_REPLY_TEXT_CHARS = 2_000;

export interface BuildReplyCommunicationParams {
  /** `Patient/<id>` — the reply's own patient reference, which is what patient-compartment access is based on. */
  patientReference: string;
  taskId: string;
  appointmentId: string;
  /** The reply with quoted history already stripped. */
  text: string;
  /** ISO datetime; defaults to now. */
  received?: string;
}

/**
 * The patient's reply, kept only when it leaves work for staff (a Task), so they can read what was
 * asked instead of calling back. Clinic operational record inside the clinic's own project — never
 * copied into logs or AuditEvents.
 */
export function buildReplyCommunication(params: BuildReplyCommunicationParams): Communication {
  const { patientReference, taskId, appointmentId, text, received = new Date().toISOString() } = params;
  return {
    resourceType: 'Communication',
    status: 'completed',
    subject: { reference: patientReference },
    sender: { reference: patientReference },
    basedOn: [{ reference: `Task/${taskId}` }],
    about: [{ reference: `Appointment/${appointmentId}` }],
    medium: [
      {
        coding: [
          { system: 'http://terminology.hl7.org/CodeSystem/v3-ParticipationMode', code: 'EMAILWRIT', display: 'email' },
        ],
      },
    ],
    received,
    payload: [{ contentString: text.slice(0, MAX_REPLY_TEXT_CHARS) }],
  };
}
