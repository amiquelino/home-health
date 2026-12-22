export type ConfirmationIntent = 'confirm' | 'reschedule' | 'cancel' | 'handoff' | 'unknown';

/** Minimal read of the current Appointment state needed to decide an action. */
export interface AppointmentSnapshot {
  appointmentId: string;
  projectId: string;
  /** ISO start time at the moment the link/token was minted — used to detect a reschedule. */
  start: string;
  /** FHIR Appointment.status. Only 'booked' is "pending"; anything else is a terminal state. */
  appointmentStatus: string;
  /** FHIR participant.status of the Patient actor. */
  participantStatus: 'needs-action' | 'accepted' | 'declined' | 'tentative';
}

export type ConfirmationAction =
  | 'confirmed'
  | 'already-confirmed'
  | 'reschedule-requested'
  | 'cancel-flagged'
  | 'handed-off'
  | 'unknown'
  | 'not-pending';

export type ConfirmationTemplateKey =
  | 'confirmed'
  | 'reschedule-ack'
  | 'flagged-ack'
  | 'handoff-ack'
  | 'unknown-ack'
  | 'already-done';

export type ConfirmationTaskReason = 'reschedule' | 'review' | 'handoff';

export type ConfirmationMutation =
  | { type: 'confirmParticipant' }
  | { type: 'createTask'; reason: ConfirmationTaskReason };

export interface ConfirmationDecision {
  action: ConfirmationAction;
  templateKey: ConfirmationTemplateKey;
  params: Record<string, unknown>;
  mutation?: ConfirmationMutation;
}
