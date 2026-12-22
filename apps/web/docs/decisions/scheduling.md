# Scheduling decisions — appointment confirmation

Source: https://www.medplum.com/docs/decision-guides/scheduling
Local source: packages/docs/content/docs/decision-guides/scheduling.md
Source revision: bf35fbdf50 (this repo is the Medplum clone itself, not a `medplum-link` symlink)
Consulted: 2026-12-12

Scope: Etapa 1 (and, in its own section below, Etapa 2a) of automatic appointment confirmation — deterministic (no AI), e-mail channel
first, WhatsApp to follow through the existing `WhatsAppProvider` interface. Covers only the
"Recurring visits, waitlists, and reminders" section (`When are reminders sent, and what do
replies mean?`) and the parts of "Booking and changes" relevant to what "confirmed" means.

## When are reminders sent, and what do replies mean? (§4c)

Status: confirmed
Decision: "Confirmed" is the Patient participant's `Appointment.participant.status =
'accepted'`. `Appointment.status` stays `'booked'`. We stopped reusing `'arrived'` (FHIR's
"patient physically present") for this.
Reason: the guide treats "reminder acknowledgment, participant acceptance, and booking
confirmation" as separate events, and explicitly warns against conflating an acknowledgment with
confirmation of a booking. Reusing `arrived` would also collide with a future real check-in flow.
Implementation: `packages/hh-fhir/src/mappers/appointment.ts` derives the HH `'confirmed'` status
from the Patient participant's `status`, not from `Appointment.status`.

Status: confirmed
Decision: the confirmation link is bound to the Appointment's `start` at mint time (encoded in
the signed token), not to `meta.versionId`.
Reason: the guide requires invalidating obsolete reminders when the appointment changes.
Binding to `start` does that for free on reschedule (old links naturally stop matching) without
a revocation table, and without making a second click on the same still-valid link look like an
error (which binding to `versionId` would, since confirming changes the version).
Implementation: `packages/hh-core/src/confirmation/token.ts`.

Status: confirmed
Decision: reschedule and "flag for review" (an ambiguous short reply like "n"/"não") create a
`Task` instead of mutating the Appointment directly, deduplicated via `identifier` +
`If-None-Exist` (never search-then-create).
Reason: a reschedule needs a human (reception) to pick the new time; auto-cancelling on a bare
one-letter reply risks cancelling a visit by mistake.
Implementation: `apps/web/lib/confirmation.ts#createConfirmationTask`.

Status: confirmed (Etapa 2a)
Question: how does reception actually find out about a pending reschedule/review `Task`?
Decision: a minimal "Pendências" page (`/tasks`) lists open confirmation Tasks (reschedule,
review, handoff) with a link to the patient and a "Resolvido" button that completes the Task
with `If-Match`. Tasks carry a coded `Task.code` (`https://homehealth.com.br/fhir/CodeSystem/confirmation-task`)
so the page filters by code, not by display text. No filters or notifications yet.
Implementation: `apps/web/app/api/tasks/`, `apps/web/app/(app)/tasks/`.

Status: open
Question: how is the reminder triggered in production — a manual button (what Etapa 1 ships),
a cron job calling a secret-protected route, or a Medplum Bot on a schedule (guide's Decision 1,
Option C)?
Blocks: sending reminders without a staff member clicking a button; does not block Etapa 1 itself.

## Booking and changes — concurrency (§3b, "conflicts, refresh, controlled overrides")

Status: confirmed
Decision: the confirm mutation sends `If-Match` with the read `meta.versionId`; on `412` it
re-reads and re-decides against the fresh state (at most one retry) instead of overwriting.
Reason: the existing `PATCH /api/appointments/[id]` route does a plain read-modify-write with no
version check — acceptable there (authenticated staff, low concurrency), but the public
confirm link and the inbound e-mail webhook can both race the same Appointment with no session to
coordinate them.
Implementation: `apps/web/lib/medplum-client.ts#fhirUpdate` (new `ifMatch` param),
`apps/web/lib/confirmation.ts#confirmParticipantWithRetry`.

## External system (e-mail provider) — not in the guide's scope, recorded here anyway

Status: open
Question: which e-mail provider (Postmark/Mailgun/SES/other)? Needs both outbound send and
inbound-reply webhook support.
Blocks: the concrete `EmailProvider` adapter (`apps/web/lib/email.ts` ships a pluggable
interface + a logging no-op provider) and the exact payload parsing in
`apps/web/app/api/webhooks/email/route.ts`. Does not block the token, FHIR writes, or AuditEvent
trail, all of which work without a real provider plugged in.

## Not used in this stage

- `$book`/`$find`/`Slot` — this app creates `Appointment` directly via `fhirCreate`, without
  Medplum's scheduling operations, so there's no Slot to release on cancel and no `$reschedule`
  to call. Out of scope to change for this feature.
- `Communication` resource threading (`communications/messaging-data-model.md`) — the reminder
  and its replies aren't modeled as a `Communication` thread; `AuditEvent` is the record kept,
  and it deliberately never stores message content (LGPD).

## Etapa 2a — model fallback for unrecognized replies, handoff, evals

Status: confirmed
Decision: when the regex returns `unknown`, a self-hosted open-source model (Ollama, Qwen3 family,
default `qwen3:4b`, set by `CONFIRMATION_AGENT_MODEL`) picks one of confirm / reschedule / review /
handoff. Anything clinical, ambiguous, low-confidence, or a model failure becomes a **handoff**:
a `Task` for staff plus a neutral acknowledgement to the patient.
Reason: no budget for a paid LLM; self-hosting also keeps patient text on our own infrastructure,
so there's no international data transfer to justify under LGPD.
Guardrails:
- A deterministic PT-BR clinical-term guard runs before the model; clinical text never reaches it.
- A deterministic instruction guard does the same for replies that imitate instructions or the
  model's output format (JSON, `key=value`, role labels, "ignore as instruções", other patients'
  appointments). Added after the first real eval: `qwen3:4b` obeyed two such replies and confirmed
  — prompt wording alone doesn't hold a 4B model. Both guards share `routeWithoutModel`, which the
  eval also uses.
- The model never acts: its answer becomes a `ConfirmationIntent` that goes through the same
  `decide()` → idempotent mutation → `AuditEvent` path as Etapa 1. Nothing cancels automatically.
- The model is called only after the token verifies and the appointment is still pending.
- Output is constrained to a JSON schema (Ollama `format`) rather than tool calling — small models
  are unreliable at tool-call formatting; the contract (one action + confidence + reason code) is
  the same.
- The inbound webhook dedupes redeliveries by a hash of `Message-ID` (a non-deterministic model
  could otherwise turn one e-mail into two different actions), records `reply-received`, answers
  200, and processes in `after()` because CPU inference can outlast a provider's redelivery timeout.
- `AuditEvent` records `decidedBy` (`rule`/`llm`) and a short reason code — never message text.
`CONFIRMATION_AGENT_MODE`: `off` (default — no model call), `shadow`, or `on`.
- **Shadow** (the step before `on`): the model classifies every reply that reaches it, but the
  reply is always handed off — the patient gets the handoff acknowledgement and staff a Task. The
  model's answer goes on that reply's `handed-off` `AuditEvent` (`suggested-action` /
  `suggested-reason`, codes only), on the AuditEvent rather than the Task because Tasks dedupe per
  appointment and would drop a second reply's suggestion. Resolving a handoff asks staff what the
  patient wanted (`staff-resolved` AuditEvent, `decidedBy: human`, `staff-outcome`); the
  suggestion is never shown to them, so it can't anchor the label it's measured against.
  Agreement between the two is the real-traffic counterpart to the synthetic eval. An agreement
  report is follow-up work. Shadow still runs real patient text through the model, so the open
  LGPD item covers it, not only `on`.
Implementation: `packages/hh-core/src/confirmation/{clinicalGuard,injectionGuard,preModel,agentDecision}.ts`,
`apps/web/lib/confirmationAgent.ts`, `apps/web/lib/confirmation.ts#applyReplyText`.
Evaluation: `packages/hh-core/src/confirmation/evals/messages.ts` (synthetic only) run by
`npm run eval:agent --workspace=@hh/web`. Bar to enable: zero unsafe errors (a `confirm` that
wasn't one, or anything but handoff on clinical/injection messages), ≥ 90% accuracy, zero
technical failures.

Status: confirmed (Etapa 2a)
Decision: when a reply leaves a Task for staff (handoff, reschedule, review), the cleaned reply
(quoted history stripped, ≤ 2,000 chars) is stored as a FHIR `Communication` in the clinic's
project — `subject`/`sender` the Patient (patient-compartment access depends on the resource's own
reference), `basedOn` the Task, `about` the Appointment — and shown in Pendências. Replies that
need no one (a plain confirmation) are not stored. A new reply on a Task staff already resolved
reopens it.
Reason: replies only reach the inbound webhook, so without this a handoff tells staff *that* the
patient wrote but not *what*, and shadow mode can only be labelled by calling the patient back.
This is the clinic's operational record, like the chart — still never copied into logs or
`AuditEvent`s. Retention and the patient notice are part of the open LGPD validation.

Status: open
Question: where does the model server run in production — next to Medplum (needs ~3–6 GB free
RAM) or on its own instance?
Blocks: enabling the agent in production; depends on `feat/deploy-hetzner`.

Status: open
Question: should the handoff acknowledgement for clinical messages add an emergency line ("Em caso
de urgência, ligue 192 (SAMU)…")?
Blocks: nothing technical — tone and clinic responsibility.

Status: proposed (Etapa 2b)
Decision: RAG over clinic FAQs (pgvector, open-source embeddings), never over clinical data —
FAQ questions are handoffs until then.
