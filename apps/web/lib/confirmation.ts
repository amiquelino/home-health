import 'server-only';
import { createHash } from 'node:crypto';
import type { Appointment, AuditEvent, Task } from '@medplum/fhirtypes';
import {
  decide,
  mintConfirmationToken,
  verifyConfirmationToken,
  type ConfirmationAction,
  type ConfirmationDecision,
  type ConfirmationIntent,
  type ConfirmationTokenPayload,
  type AppointmentSnapshot,
} from '@hh/core';
import { buildAuditEvent, findPatientParticipant, type AuditSubtype } from '@hh/fhir';
import { fhirCreate, fhirCreateIfNoneExist, fhirGet, fhirUpdate, VersionConflictError } from './medplum-client';

// 14 days is generous relative to typical lead time, but bounded — an abandoned link eventually
// stops working instead of staying valid forever.
const TOKEN_TTL_SECONDS = 14 * 24 * 60 * 60;
const TASK_IDENTIFIER_SYSTEM = 'https://homehealth.com.br/fhir/identifier/confirmation-task';

function getSecret(): string {
  const secret = process.env.EMAIL_CONFIRM_SECRET;
  if (!secret) throw new Error('EMAIL_CONFIRM_SECRET is not configured');
  return secret;
}

export function mintReminderToken(appointment: { id: string; projectId: string; start: string }): string {
  const exp = Math.floor(Date.now() / 1000) + TOKEN_TTL_SECONDS;
  return mintConfirmationToken(
    { appointmentId: appointment.id, projectId: appointment.projectId, start: appointment.start, exp },
    getSecret()
  );
}

/** Both links land on the same public page; `action` only pre-selects a button — it never
 *  auto-submits on page load (GET must stay side-effect-free, see the public route). */
export function buildConfirmationLinks(token: string): { confirmUrl: string; rescheduleUrl: string } {
  const base = (process.env.NEXTAUTH_URL ?? 'http://localhost:3000').replace(/\/$/, '');
  return {
    confirmUrl: `${base}/confirm/${token}?action=confirm`,
    rescheduleUrl: `${base}/confirm/${token}?action=reschedule`,
  };
}

type LoadFailureReason = 'invalid' | 'expired' | 'rescheduled' | 'not-found';

type VerifiedLoad =
  | { ok: true; payload: ConfirmationTokenPayload; appointment: Appointment }
  | { ok: false; reason: LoadFailureReason };

async function loadVerifiedAppointment(token: string): Promise<VerifiedLoad> {
  const verification = verifyConfirmationToken(token, getSecret());
  if (!verification.valid) {
    return { ok: false, reason: verification.reason === 'expired' ? 'expired' : 'invalid' };
  }
  const { payload } = verification;

  let appointment: Appointment;
  try {
    appointment = await fhirGet<Appointment>('Appointment', payload.appointmentId, payload.projectId);
  } catch {
    return { ok: false, reason: 'not-found' };
  }

  // The link is bound to the `start` it was minted for — a reschedule changes `start`, which
  // invalidates every outstanding link for the old time without needing a revocation list.
  if (appointment.start !== payload.start) {
    return { ok: false, reason: 'rescheduled' };
  }

  return { ok: true, payload, appointment };
}

function toSnapshot(payload: ConfirmationTokenPayload, appointment: Appointment): AppointmentSnapshot {
  const patientParticipant = findPatientParticipant(appointment);
  return {
    appointmentId: payload.appointmentId,
    projectId: payload.projectId,
    start: appointment.start ?? payload.start,
    appointmentStatus: appointment.status,
    participantStatus: (patientParticipant?.status as AppointmentSnapshot['participantStatus']) ?? 'needs-action',
  };
}

export interface ConfirmationSummary {
  patientName: string;
  practitionerName: string;
  start: string;
  alreadyConfirmed: boolean;
  pending: boolean;
}

export type SummaryResult = { ok: true; summary: ConfirmationSummary } | { ok: false; reason: LoadFailureReason };

/** Read-only — used by the page's GET, which must never mutate (link-prefetch safety). */
export async function getConfirmationSummary(token: string): Promise<SummaryResult> {
  const loaded = await loadVerifiedAppointment(token);
  if (!loaded.ok) return loaded;

  const { appointment } = loaded;
  const patientParticipant = findPatientParticipant(appointment);
  const practitionerParticipant = appointment.participant?.find((p) => p.actor?.reference?.startsWith('Practitioner/'));

  return {
    ok: true,
    summary: {
      patientName: patientParticipant?.actor?.display ?? '',
      practitionerName: practitionerParticipant?.actor?.display ?? '',
      start: appointment.start ?? loaded.payload.start,
      alreadyConfirmed: patientParticipant?.status === 'accepted',
      pending: appointment.status === 'booked',
    },
  };
}

export type ApplyResult = { ok: true; decision: ConfirmationDecision } | { ok: false; reason: LoadFailureReason };

/** Applies a patient's intent (button click or parsed e-mail reply) — the only path that mutates. */
export async function applyConfirmationAction(token: string, intent: ConfirmationIntent): Promise<ApplyResult> {
  const loaded = await loadVerifiedAppointment(token);
  if (!loaded.ok) return loaded;

  const { payload, appointment } = loaded;
  let decision = decide(intent, toSnapshot(payload, appointment));

  if (decision.mutation?.type === 'confirmParticipant') {
    decision = await confirmParticipantWithRetry(payload, appointment, intent, decision);
  } else if (decision.mutation?.type === 'createTask') {
    await createConfirmationTask(payload, decision.mutation.reason);
  }

  await recordAudit(decision.action, payload.appointmentId, payload.projectId);
  return { ok: true, decision };
}

/** Records that a reminder was sent — called by the send-reminder route, not by this module's own flow. */
export async function recordReminderSent(appointmentId: string, projectId: string): Promise<void> {
  await recordAudit('reminder-sent', appointmentId, projectId);
}

/**
 * Decodes a token without applying anything — used by the inbound e-mail webhook to resolve
 * which appointment/project a reply belongs to before deciding whether to rate-limit a fallback
 * reply. Returns undefined for any invalid/expired token (the webhook just drops those).
 */
export function peekTokenAppointment(token: string): { appointmentId: string; projectId: string } | undefined {
  const verification = verifyConfirmationToken(token, getSecret());
  if (!verification.valid) return undefined;
  return { appointmentId: verification.payload.appointmentId, projectId: verification.payload.projectId };
}

async function confirmParticipantWithRetry(
  payload: ConfirmationTokenPayload,
  appointment: Appointment,
  intent: ConfirmationIntent,
  decision: ConfirmationDecision
): Promise<ConfirmationDecision> {
  let current = appointment;

  for (let attempt = 0; attempt < 2; attempt++) {
    const patientParticipant = findPatientParticipant(current);
    if (!patientParticipant) return decision; // defensive — a well-formed Appointment always has one

    const updated: Appointment = {
      ...current,
      participant: current.participant?.map((p) => (p === patientParticipant ? { ...p, status: 'accepted' } : p)),
    };

    try {
      await fhirUpdate<Appointment>(
        'Appointment',
        payload.appointmentId,
        updated,
        payload.projectId,
        current.meta?.versionId ? `W/"${current.meta.versionId}"` : undefined
      );
      return decision;
    } catch (err) {
      if (!(err instanceof VersionConflictError)) throw err;
      // Someone else (another click, the webhook) changed it since we read it — reload and
      // re-decide against the current truth instead of blindly overwriting.
      current = await fhirGet<Appointment>('Appointment', payload.appointmentId, payload.projectId);
      const redecided = decide(intent, toSnapshot(payload, current));
      if (redecided.mutation?.type !== 'confirmParticipant') return redecided;
      decision = redecided;
    }
  }

  current = await fhirGet<Appointment>('Appointment', payload.appointmentId, payload.projectId);
  return decide(intent, toSnapshot(payload, current));
}

async function createConfirmationTask(payload: ConfirmationTokenPayload, reason: 'reschedule' | 'review'): Promise<void> {
  // Bound to `start` too, so a reschedule (new token, new `start`) doesn't dedupe against a
  // stale request tied to the old time.
  const identifierValue = createHash('sha256').update(`${payload.appointmentId}:${reason}:${payload.start}`).digest('hex');

  const task: Task = {
    resourceType: 'Task',
    status: 'requested',
    intent: 'order',
    identifier: [{ system: TASK_IDENTIFIER_SYSTEM, value: identifierValue }],
    code: { text: reason === 'reschedule' ? 'Pedido de reagendamento' : 'Revisar resposta do paciente' },
    focus: { reference: `Appointment/${payload.appointmentId}` },
    authoredOn: new Date().toISOString(),
  };

  await fhirCreateIfNoneExist<Task>('Task', task, TASK_IDENTIFIER_SYSTEM, identifierValue, payload.projectId);
}

const AUDIT_SUBTYPE_BY_ACTION: Partial<Record<ConfirmationAction, AuditSubtype>> = {
  confirmed: 'confirmed',
  'already-confirmed': 'already-confirmed',
  'reschedule-requested': 'reschedule-requested',
  'cancel-flagged': 'review-flagged',
  unknown: 'intent-unknown',
  'not-pending': 'not-pending',
};

async function recordAudit(action: ConfirmationAction | 'reminder-sent', appointmentId: string, projectId: string): Promise<void> {
  const subtype = action === 'reminder-sent' ? 'reminder-sent' : AUDIT_SUBTYPE_BY_ACTION[action];
  if (!subtype) return;
  const event = buildAuditEvent({ subtype, appointmentId });
  await fhirCreate<AuditEvent>('AuditEvent', event, projectId);
}
