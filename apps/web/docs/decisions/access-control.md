# Access-control decisions — practices and roles

Source: https://www.medplum.com/docs/decision-guides/access-control
Local source: packages/docs/content/docs/decision-guides/access-control.md
Source revision: df660bece9 (repo HEAD 7b77330236 when consulted)
Consulted: 2026-12-29

Scope: who sees what inside and across practices. Issue #48. Tenancy model:
[tenancy-design.md](./tenancy-design.md).

Status legend: **confirmed**, **proposed**, **open** (as in tenancy-design.md).

## Before you start

### Who needs access?

- **Confirmed:** practice owner, team professional (`practitioner` role), patients through token
  links only, and server flows without a user (webhooks, confirm page, signup, team invite).

### Does this restriction need to prevent API access, or only change what the UI displays?

- **Confirmed (user, 2026-12-30; done in #74): Option A, prevent access**, enforced by the Medplum
  AccessPolicy. Clinical data across practices is LGPD-sensitive; a BFF filter is one missed
  check away from a leak (#67 fixed several). Every user request runs on behalf of the user's
  membership: `withAuth` for API routes, `asSignedInUser` for server pages (`lib/with-auth.ts`).
  `asService` is kept for sign-in, invites and team removal, payment settings and writes to
  Practitioner (read-only to users); requests without a user (webhooks, public confirmation
  links, signup) also run as the service. `lib/team-scope.ts` still applies the within-practice
  scope on top.

## Data separation and sharing

- **Proposed:** no data shared between practices (see tenancy-design.md, clinical sharing).

## Role data scope

### Patient and care-team scope

- **Confirmed (current behaviour):** an owner sees the whole practice; a professional sees
  patients registered to them and patients booked with them (`canAccessPatient`).
- **Confirmed (user, 2026-12-30): keep it.** A professional does not see every patient of the
  practice, only their own and those booked with them.
- **Proposed: the AccessPolicy enforces the practice boundary only.** "Own patients plus patients
  booked with me" is not one `_compartment` criterion, and per-professional accounts would drop
  the booked-with-me patients. The within-practice scope stays in `lib/team-scope.ts`, on top of
  the policy.

### Tenant scope, if applicable

- **Proposed: Option A, access to one tenant**, through a parameterized AccessPolicy on
  `meta.accounts` = the practice Organization. Options B–D are not needed (one practice per
  account).

### How do these policies combine?

- Policies are additive. **Proposed:** one practice policy per membership; owners get the same
  data scope plus write access to team and billing resources. Every membership needs an explicit
  policy: a membership without one has full project access.

## Role permissions

- **Proposed:** professionals read/write Patient, Appointment, ClinicalImpression, Task within the
  practice; read-only Practitioner for their own team; no access to `ClientApplication`,
  `ProjectMembership` or other practices' Practitioners. Owners additionally manage team members
  and payment settings.
- The password hash is gone from Practitioner (sign-in below), and so is the payment provider key
  (#74): it lives in a `Basic` resource, a type the practice policy doesn't grant, read only by
  the payment routes with the service client. Team members can read their colleagues'
  Practitioners, so nothing secret may live there.

## Administration

- **Proposed:** only the service client is project admin. Owners administer their team through
  BFF routes, never with project-admin rights.

### Sign-in

- **Confirmed (user, 2026-12-30): sign-in moves to Medplum Users.** Each user gets a Medplum User
  and a ProjectMembership with the practice policy; the BFF sends
  `X-Medplum-On-Behalf-Of: <ProjectMembership>` from the admin client, so the policy applies to
  every user request. The password-hash extension on Practitioner goes away. There are no real
  users yet, so no hash migration: local demo data is migrated with `npm run migrate:practices`,
  which gives every user the same demo password.
- **Confirmed (setup requirement):** the app's ClientApplication must be a project admin (invite,
  `$set-accounts` and On-Behalf-Of all need it), and the Medplum server needs `appBaseUrl`, or
  invite fails with a 500. Locally: `npm run medplum:make-admin`; in production a super admin
  sets the flag once.
- **Open: login rate limit in production.** Medplum limits `/auth/login` to 5 per minute per
  client IP (`defaultLoginRateLimit`), and every login reaches it from the app server's IP, so
  the limit would apply to all practices together. Options: raise it on our self-hosted server
  and rate-limit per e-mail in the app; or forward the browser's IP through a trusted proxy
  (`trust proxy` is 1). Local dev sets 60. Blocks: going to production.

### What Medplum does with accounts (spike, 2026-12-30, local Medplum 5.1.13)

Practice policy `X?_compartment=%practice` on a membership; requests from the admin client with
`X-Medplum-On-Behalf-Of: ProjectMembership/<id>`.

| Request on behalf of a practice A user | Result |
|---|---|
| Create a Patient with no `meta.accounts` | 403 |
| Create a Patient with `meta.accounts: [A]` | 201, account A |
| Create a Patient with `meta.accounts: [B]` | 403 |
| Create a Patient with `meta.accounts: [A, B]` | **201, accounts A and B** |
| Create an Appointment or ClinicalImpression for an A patient | 201, inherits A |
| Create a Task with only `focus: Appointment` | 403 |
| Create a Task with `for: Patient` (A patient) | 201, inherits A |
| Read, update, or book for a practice B patient | 404 / 404 / 403 |
| Update an A patient without `meta`, or with `meta.accounts: [B]` | 200, keeps A |
| Read own Practitioner before it has an account | 404 |
| Read ProjectMembership / ClientApplication | 403 / none |

- **Confirmed by the spike: the app sets `meta.accounts` from the session's practice on every
  create, and never copies `meta` from a request body.** The policy does not stop an admin
  client from adding another practice's account.
- **Done (#74):** every create sets the practice with `inPractice()` in `lib/practice.ts`: the
  session's practice for user requests, the Appointment's for confirmation writes (Tasks, now
  with `for: Patient`, reply Communications and AuditEvents).
- `/auth/me` leaves `access` out of the membership, so the app reads the stored membership to
  find the practice.
- Local Medplum 5.1.13 does **not** refuse an inactive membership under On-Behalf-Of (newer
  server code does). The app checks the membership on every request, cached 30 s per process, so
  a removed member is cut off at once on the instance that removed them and within 30 s on
  others.

## Patient and caregiver access

- **Confirmed: no patient login.** Signed, expiring tokens (confirmation link, Reply-To) scoped to
  one appointment; the server verifies them with the service client.

## Third-party app access and network restrictions

- Not applicable yet: no third-party apps or network rules planned.
