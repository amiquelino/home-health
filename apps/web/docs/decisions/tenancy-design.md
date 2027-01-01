# Tenancy decisions — practices

Source: https://www.medplum.com/docs/decision-guides/tenancy-design
Local source: packages/docs/content/docs/decision-guides/tenancy-design.md
Source revision: df660bece9 (repo HEAD 7b77330236 when consulted)
Consulted: 2026-12-29

Scope: how independent practices (clinics) are kept apart in one deployment. Issue #48. Access
rules for people inside a practice are in [access-control.md](./access-control.md).

Status legend: **confirmed** (the user decided, or the product already works this way and the
user has not asked to change it), **proposed** (agent recommendation, waiting for the user),
**open** (not decided; says what it blocks).

## Current state (2026-12-29)

- One Medplum project (`MEDPLUM_PROJECT_ID`) holds every practice.
- A practice is an owner `Practitioner` plus team members whose `OWNER_ID` extension points to the
  owner. Patients belong to a practice through `Patient.generalPractitioner`.
- Users are not Medplum users: each is a `Practitioner` with an app-managed password hash in an
  extension; the app signs in with NextAuth and reads FHIR with one client-credentials service
  token. No `AccessPolicy` exists, so the BFF's checks (`lib/team-scope.ts`) are the only tenant
  boundary. PR #67 closed the id-based gaps found in those checks.

## 1. Do you need a multi-tenant application design?

- **Confirmed: yes.** Each practice is a separate customer (its own subscription, team, patients,
  financials). No practice may see another's data.

## 2. What does a tenant represent in your application?

- **Confirmed: a practice** (owner plus team). Today it is implied by `OWNER_ID`.
- **Proposed: model it as an `Organization`** per practice, the tenant resource the Medplum
  multi-tenant guide expects (`meta.accounts`, parameterized policies). The owner's practitioner
  stays the billing account; the Organization is the data boundary.

## 3. What data and administration must remain independent?

### Choose the Patient and project model

- **Confirmed (user, 2026-12-30): B — separate Patient per practice, one project.** It is what
  the data already is: a patient registered in two practices is two Patient resources. No
  migration of identities, and it works on Medplum's hosted service as well as self-hosted.
  C (project per practice) was rejected: it needs self-hosting with project creation per signup
  and one service client per project, for isolation B also gives once the AccessPolicy is in place.

### Choose clinical sharing separately

- **Proposed: no sharing.** Each practice keeps its own record; a patient seen in two practices
  has two independent charts. There is no referral or shared-chart feature planned.

## 4. How should people work across tenants?

- **Proposed: one practice per staff account.** A professional working in two practices has two
  accounts. Matches today's signup and team invite.
- **Confirmed: no patient portal.** Patients act only through signed token links (appointment
  confirmation) and e-mail replies; they have no login.
- **Open: what happens when a professional leaves a practice.** Today removal sets
  `active: false`; their patients and notes stay with the practice. Blocks: nothing now; needed
  before offering "move to another practice".

### How the data model affects sign-in

With B and one project, each user needs a Medplum identity (User + ProjectMembership with a
parameterized AccessPolicy) for Medplum to enforce the boundary. See the sign-in decision in
[access-control.md](./access-control.md).

## Before you implement — migration plan (done in #74)

1. Create one `Organization` per owner; record it on the owner and team members.
2. `$set-accounts` on each practice's Patients (with `propagate: true`) and Practitioners. Check
   that confirmation `Task`s (focus = Appointment, no `for`) and `AuditEvent`s get the account; set
   it explicitly where they don't.
3. New writes set `meta.accounts` from the session's practice.
4. Create users and memberships with the practice policy, then switch BFF reads to
   `X-Medplum-On-Behalf-Of` (see access-control.md). Keep the service client only for flows
   without a signed-in user: public confirm page, inbound webhooks, signup, team invite.
5. Run the two-practice isolation check against the policy (`npm run check:tenancy`, which also
   reads as practice B straight from Medplum, without the app's checks). **Proposed: keep the
   app-layer filters** in `lib/team-scope.ts`: they carry the within-practice scope the policy
   can't express, and they are a second line if a route forgets something.
