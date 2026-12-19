import type { AppointmentSnapshot, ConfirmationDecision, ConfirmationIntent } from './types';

/**
 * Pure state machine: given the patient's intent and a snapshot of the current
 * Appointment/participant state, decide what should happen. No I/O — the caller
 * applies `mutation` (if any) against FHIR and renders `templateKey` for the channel.
 */
export function decide(intent: ConfirmationIntent, snapshot: AppointmentSnapshot): ConfirmationDecision {
  const params = { appointmentId: snapshot.appointmentId };

  // Any terminal Appointment.status (cancelled/fulfilled/noshow) is no longer pending —
  // a late click or reply never revives it.
  if (snapshot.appointmentStatus !== 'booked') {
    return { action: 'not-pending', templateKey: 'already-done', params };
  }

  switch (intent) {
    case 'confirm':
      if (snapshot.participantStatus === 'accepted') {
        return { action: 'already-confirmed', templateKey: 'already-done', params };
      }
      return {
        action: 'confirmed',
        templateKey: 'confirmed',
        params,
        mutation: { type: 'confirmParticipant' },
      };

    case 'reschedule':
      return {
        action: 'reschedule-requested',
        templateKey: 'reschedule-ack',
        params,
        mutation: { type: 'createTask', reason: 'reschedule' },
      };

    case 'cancel':
      // A bare "não"/"n" does not cancel on its own — it flags the appointment for
      // staff review, so an ambiguous one-word reply can't accidentally cancel a visit.
      return {
        action: 'cancel-flagged',
        templateKey: 'flagged-ack',
        params,
        mutation: { type: 'createTask', reason: 'review' },
      };

    case 'handoff':
      return {
        action: 'handed-off',
        templateKey: 'handoff-ack',
        params,
        mutation: { type: 'createTask', reason: 'handoff' },
      };

    case 'unknown':
    default:
      return { action: 'unknown', templateKey: 'unknown-ack', params };
  }
}
