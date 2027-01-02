import 'server-only';
import { createHash } from 'node:crypto';
import type { Appointment, AuditEvent, Communication, Task } from '@medplum/fhirtypes';
import {
  applyAgentMode,
  decide,
  decodeReplyToken,
  mintConfirmationToken,
  mintReplyToken,
  routeWithoutModel,
  verifyConfirmationToken,
  verifyReplyToken,
  type AgentDecision,
  type AgentReasonCode,
  type ConfirmationAction,
  type ConfirmationDecision,
  type ConfirmationIntent,
  type ConfirmationTaskReason,
  type ConfirmationTokenPayload,
  type AppointmentSnapshot,
  type StaffOutcome,
} from '@hh/core';
import {
  AUDIT_SUBTYPE_SYSTEM,
  CONFIRMATION_TASK_LABELS,
  CONFIRMATION_TASK_SYSTEM,
  HH_EXT,
  buildAuditEvent,
  buildReplyCommunication,
  findPatientParticipant,
  type AuditSubtype,
} from '@hh/fhir';
import { classifyReply, confirmationAgentMode } from './confirmationAgent';
import { fhirCreate, fhirCreateIfNoneExist, fhirGet, fhirSearch, fhirUpdate, VersionConflictError } from './medplum-client';
import { accountsOf, inPractice } from './practice';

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

/**
 * The reminder's Reply-To. Its own short token: the link token is too long for an e-mail
 * local part. The project isn't in the token; replies resolve to MEDPLUM_PROJECT_ID, the one
 * project every practice lives in today (revisit if tenancy moves to a project per practice, #48).
 */
export function buildReplyToAddress(appointment: { id: string; projectId: string; start: string }): string {
  const exp = Math.floor(Date.now() / 1000) + TOKEN_TTL_SECONDS;
  const token = mintReplyToken(
    { appointmentId: appointment.id, projectId: appointment.projectId, start: appointment.start, exp },
    getSecret()
  );
  return `confirm+${token}@${process.env.EMAIL_REPLY_DOMAIN ?? 'localhost'}`;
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
  // Link tokens are `<body>.<signature>`; reply-address tokens are plain base32.
  if (!token.includes('.')) return loadReplyTokenAppointment(token);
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

async function loadReplyTokenAppointment(token: string): Promise<VerifiedLoad> {
  const decoded = decodeReplyToken(token);
  const projectId = process.env.MEDPLUM_PROJECT_ID;
  if (!decoded || !projectId) return { ok: false, reason: 'invalid' };

  let appointment: Appointment;
  try {
    appointment = await fhirGet<Appointment>('Appointment', decoded.appointmentId, projectId);
  } catch {
    return { ok: false, reason: 'not-found' };
  }
  if (!appointment.start) return { ok: false, reason: 'invalid' };

  // The MAC covers `start`, so a reply to a reminder for the old time fails here after a reschedule.
  const verification = verifyReplyToken(token, { projectId, start: appointment.start }, getSecret());
  if (!verification.valid) return { ok: false, reason: verification.reason === 'expired' ? 'expired' : 'invalid' };

  return {
    ok: true,
    payload: { appointmentId: decoded.appointmentId, projectId, start: appointment.start, exp: decoded.exp },
    appointment,
  };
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

export interface DecisionMeta {
  decidedBy: 'rule' | 'llm' | 'human';
  reasonCode?: AgentReasonCode;
  /** Shadow mode: the model's answer, recorded on the audit but not applied. */
  suggestion?: AgentDecision;
}

/** Applies an explicit intent (a button click on the public page). */
export async function applyConfirmationAction(token: string, intent: ConfirmationIntent): Promise<ApplyResult> {
  const loaded = await loadVerifiedAppointment(token);
  if (!loaded.ok) return loaded;
  const decision = await applyDecision(loaded.payload, loaded.appointment, intent, { decidedBy: 'rule' });
  return { ok: true, decision };
}

/**
 * Applies a free-text reply. The intent is only resolved — and the model only consulted — once
 * the token checks out and the appointment is still pending, so a forged link or a late reply
 * never costs an inference.
 */
export async function applyReplyText(token: string, rawText: string): Promise<ApplyResult> {
  const loaded = await loadVerifiedAppointment(token);
  if (!loaded.ok) return loaded;

  const { payload, appointment } = loaded;
  const snapshot = toSnapshot(payload, appointment);
  if (snapshot.appointmentStatus !== 'booked') {
    const decision = await applyDecision(payload, appointment, 'unknown', { decidedBy: 'rule' });
    return { ok: true, decision };
  }

  const { intent, ...meta } = await resolveIntent(rawText, { appointmentStart: snapshot.start });
  const decision = await applyDecision(payload, appointment, intent, meta, rawText);
  return { ok: true, decision };
}

/**
 * Channel-agnostic: rule and guards first (clinical or instruction-like text never reaches the
 * model), then the model unless `CONFIRMATION_AGENT_MODE` is off — applied when on, only
 * recorded when shadow.
 */
export async function resolveIntent(
  text: string,
  ctx: { appointmentStart: string }
): Promise<DecisionMeta & { intent: ConfirmationIntent }> {
  const route = routeWithoutModel(text);
  if (route) return { ...route, decidedBy: 'rule' };
  const mode = confirmationAgentMode();
  if (mode === 'off') return { intent: 'unknown', decidedBy: 'rule' };

  const { intent, reasonCode, suggestion } = applyAgentMode(mode, await classifyReply(text, ctx));
  // In shadow mode a human decides; the handoff itself is a rule, the model only suggested.
  return { intent, reasonCode, suggestion, decidedBy: suggestion ? 'rule' : 'llm' };
}

async function applyDecision(
  payload: ConfirmationTokenPayload,
  appointment: Appointment,
  intent: ConfirmationIntent,
  meta: DecisionMeta,
  /** The patient's reply, when there is one — kept only if it leaves a Task for staff. */
  replyText?: string
): Promise<ConfirmationDecision> {
  let decision = decide(intent, toSnapshot(payload, appointment));

  if (decision.mutation?.type === 'confirmParticipant') {
    decision = await confirmParticipantWithRetry(payload, appointment, intent, decision);
  } else if (decision.mutation?.type === 'createTask') {
    const task = await createConfirmationTask(payload, appointment, decision.mutation.reason);
    if (replyText && task.id) {
      await storeReply(payload, appointment, task.id, replyText);
      await reopenIfResolved(task, payload.projectId);
    }
  }

  await recordAudit(decision.action, payload.appointmentId, payload.projectId, meta, appointment);
  return decision;
}

export interface ReplyHistory {
  messageIdHashes: Set<string>;
  /** Audit subtypes already recorded for this appointment. */
  subtypes: Set<string>;
}

/** What the inbound webhook needs to dedupe redeliveries and cap acknowledgements. */
export async function getReplyHistory(appointmentId: string, projectId: string): Promise<ReplyHistory> {
  const events = await fhirSearch<AuditEvent>(
    'AuditEvent',
    { entity: `Appointment/${appointmentId}`, _count: '100' },
    projectId
  );
  const hasSubtype = (e: AuditEvent, code: AuditSubtype): boolean =>
    e.subtype?.some((s) => s.system === AUDIT_SUBTYPE_SYSTEM && s.code === code) ?? false;

  const messageIdHashes = new Set<string>();
  const subtypes = new Set<string>();
  for (const e of events) {
    for (const s of e.subtype ?? []) {
      if (s.system === AUDIT_SUBTYPE_SYSTEM && s.code) subtypes.add(s.code);
    }
    if (!hasSubtype(e, 'reply-received')) continue;
    const hash = e.extension?.find((x) => x.url === HH_EXT.MESSAGE_ID_HASH)?.valueString;
    if (hash) messageIdHashes.add(hash);
  }
  return { messageIdHashes, subtypes };
}

/**
 * At most one acknowledgement per kind of outcome per appointment. An auto-responder that slips
 * past `isAutoReply` sends a new Message-ID each time, so without this cap a handoff or
 * "didn't understand" ack could ping-pong with it indefinitely.
 */
export function shouldAcknowledge(action: ConfirmationAction, history: ReplyHistory): boolean {
  const subtype = AUDIT_SUBTYPE_BY_ACTION[action];
  return !subtype || !history.subtypes.has(subtype);
}

export function hashMessageId(messageId: string): string {
  return createHash('sha256').update(messageId.trim()).digest('hex');
}

/** Written before the reply is processed, so a crash mid-processing leaves a visible trace. */
export async function recordReplyReceived(appointmentId: string, projectId: string, messageIdHash?: string): Promise<void> {
  await recordAudit('reply-received', appointmentId, projectId, { decidedBy: 'rule', messageIdHash });
}

/** What staff recorded the patient wanted when resolving a handoff — the label for shadow suggestions. */
export async function recordStaffOutcome(appointmentId: string, projectId: string, outcome: StaffOutcome): Promise<void> {
  await recordAudit('staff-resolved', appointmentId, projectId, { decidedBy: 'human', staffOutcome: outcome });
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
export async function peekTokenAppointment(
  token: string
): Promise<{ appointmentId: string; projectId: string } | undefined> {
  const loaded = await loadVerifiedAppointment(token);
  if (!loaded.ok) return undefined;
  return { appointmentId: loaded.payload.appointmentId, projectId: loaded.payload.projectId };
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

/**
 * Every reply on a Task is kept, linked by `basedOn` (a second reply reuses the deduped Task, so
 * staff see both).
 */
async function storeReply(
  payload: ConfirmationTokenPayload,
  appointment: Appointment,
  taskId: string,
  text: string
): Promise<void> {
  const patientReference = findPatientParticipant(appointment)?.actor?.reference;
  if (!patientReference || !text.trim()) return;
  const communication = buildReplyCommunication({
    patientReference,
    taskId,
    appointmentId: payload.appointmentId,
    text: text.trim(),
  });
  await fhirCreate<Communication>('Communication', inAppointmentPractice(communication, appointment), payload.projectId);
}

/**
 * The Task is deduped per appointment + reason + time, so a new reply after staff resolved it
 * lands on the completed Task. Reopen it, or that reply would never show up in Pendências.
 */
async function reopenIfResolved(task: Task, projectId: string): Promise<void> {
  if (task.status !== 'completed' || !task.id) return;
  try {
    await fhirUpdate<Task>(
      'Task',
      task.id,
      { ...task, status: 'requested', lastModified: new Date().toISOString() },
      projectId,
      task.meta?.versionId ? `W/"${task.meta.versionId}"` : undefined
    );
  } catch (err) {
    // Someone changed it meanwhile — whatever they did stands.
    if (!(err instanceof VersionConflictError)) throw err;
  }
}

async function createConfirmationTask(
  payload: ConfirmationTokenPayload,
  appointment: Appointment,
  reason: ConfirmationTaskReason
): Promise<Task> {
  // Bound to `start` too, so a reschedule (new token, new `start`) doesn't dedupe against a
  // stale request tied to the old time.
  const identifierValue = createHash('sha256').update(`${payload.appointmentId}:${reason}:${payload.start}`).digest('hex');
  const patientReference = findPatientParticipant(appointment)?.actor?.reference;

  const task: Task = {
    resourceType: 'Task',
    status: 'requested',
    intent: 'order',
    identifier: [{ system: TASK_IDENTIFIER_SYSTEM, value: identifierValue }],
    code: {
      coding: [{ system: CONFIRMATION_TASK_SYSTEM, code: reason }],
      text: CONFIRMATION_TASK_LABELS[reason],
    },
    focus: { reference: `Appointment/${payload.appointmentId}` },
    // `for` puts the Task in the patient's compartment, so it follows the patient's practice.
    ...(patientReference && { for: { reference: patientReference } }),
    authoredOn: new Date().toISOString(),
  };

  return fhirCreateIfNoneExist<Task>(
    'Task',
    inAppointmentPractice(task, appointment),
    TASK_IDENTIFIER_SYSTEM,
    identifierValue,
    payload.projectId
  );
}

const AUDIT_SUBTYPE_BY_ACTION: Partial<Record<ConfirmationAction, AuditSubtype>> = {
  confirmed: 'confirmed',
  'already-confirmed': 'already-confirmed',
  'reschedule-requested': 'reschedule-requested',
  'cancel-flagged': 'review-flagged',
  'handed-off': 'handed-off',
  unknown: 'intent-unknown',
  'not-pending': 'not-pending',
};

/**
 * Confirmation writes have no signed-in user: they take the Appointment's practice. An
 * Appointment from before practices has none; the record is then written without one (no user
 * can read it until `migrate:practices` runs) rather than failing the patient's reply.
 */
function inAppointmentPractice<T extends Task | Communication | AuditEvent>(resource: T, appointment: Appointment): T {
  const accounts = accountsOf(appointment);
  if (!accounts.length) {
    console.warn(`[confirmation] Appointment/${appointment.id} has no practice; ${resource.resourceType} written without one`);
    return resource;
  }
  return inPractice(resource, accounts);
}

async function recordAudit(
  action: ConfirmationAction | 'reminder-sent' | 'reply-received' | 'staff-resolved',
  appointmentId: string,
  projectId: string,
  meta: Partial<DecisionMeta> & { messageIdHash?: string; staffOutcome?: StaffOutcome } = {},
  appointment?: Appointment
): Promise<void> {
  const subtype =
    action === 'reminder-sent' || action === 'reply-received' || action === 'staff-resolved'
      ? action
      : AUDIT_SUBTYPE_BY_ACTION[action];
  if (!subtype) return;
  const event = buildAuditEvent({ subtype, appointmentId, ...meta });
  const forPractice = appointment ?? (await fhirGet<Appointment>('Appointment', appointmentId, projectId));
  await fhirCreate<AuditEvent>('AuditEvent', inAppointmentPractice(event, forPractice), projectId);
}
