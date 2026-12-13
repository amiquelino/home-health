# Scheduling decisions — appointment confirmation

Source: https://www.medplum.com/docs/decision-guides/scheduling
Local source: packages/docs/content/docs/decision-guides/scheduling.md
Source revision: bf35fbdf50 (this repo is the Medplum clone itself, not a `medplum-link` symlink)
Consulted: 2026-12-12

Scope: Etapa 1 of automatic appointment confirmation — deterministic (no AI), e-mail channel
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

Status: open
Question: how does reception actually find out about a pending reschedule/review `Task`? The app
has no Task UI today.
Blocks: the practical usefulness of the reschedule/flag path in production — not the resource's
creation, which already works.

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
