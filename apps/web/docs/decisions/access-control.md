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

- **Proposed: Option A, prevent access**, enforced by Medplum AccessPolicy. Clinical data across
  practices is LGPD-sensitive; a BFF filter is one missed check away from a leak (PR #67 fixed
  several). Until the policy exists, `lib/team-scope.ts` is the boundary and every id-based route
  must use it.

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
- **Proposed: hide the password-hash and payment-key extensions** from every user policy (or,
  better, stop storing them on Practitioner — see sign-in below).

## Administration

- **Proposed:** only the service client is project admin. Owners administer their team through
  BFF routes, never with project-admin rights.

### Sign-in

- **Confirmed (user, 2026-12-30): sign-in moves to Medplum Users.** Each user gets a Medplum User
  and a ProjectMembership with the practice policy; the BFF sends
  `X-Medplum-On-Behalf-Of: <ProjectMembership>` from the admin client, so the policy applies to
  every user request. The password-hash extension on Practitioner goes away. There are no real
  users yet, so no hash migration: local demo data is re-seeded.

## Patient and caregiver access

- **Confirmed: no patient login.** Signed, expiring tokens (confirmation link, Reply-To) scoped to
  one appointment; the server verifies them with the service client.

## Third-party app access and network restrictions

- Not applicable yet: no third-party apps or network rules planned.
