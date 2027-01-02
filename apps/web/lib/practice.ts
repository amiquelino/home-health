import 'server-only';
import type {
  AccessPolicy,
  Extension,
  Organization,
  Practitioner,
  ProjectMembership,
  Reference,
  Resource,
} from '@medplum/fhirtypes';
import { fhirCreate, fhirDelete, fhirSearch, fhirUpdate, medplumFetch } from './medplum-client';
import { isPolicyCurrent, PRACTICE_POLICY_TAG, practicePolicy } from './practice-policy';

/**
 * A practice is a Medplum Organization. Its records carry it in `meta.accounts`, and each user's
 * ProjectMembership grants the practice AccessPolicy with the Organization as `%practice`. See
 * docs/decisions/tenancy-design.md and access-control.md.
 *
 * The service client must be a project admin: inviting users, setting accounts and acting on
 * behalf of a membership all need it.
 */

let policyRef: Promise<Reference<AccessPolicy>> | undefined;

/**
 * The practice AccessPolicy, found by its tag (never by name), created on first use and brought
 * up to date when `practicePolicy()` has changed since it was stored.
 */
export function practicePolicyRef(): Promise<Reference<AccessPolicy>> {
  policyRef ??= (async () => {
    const { system, code } = PRACTICE_POLICY_TAG;
    const [stored] = await fhirSearch<AccessPolicy>('AccessPolicy', { _tag: `${system}|${code}` });
    if (!stored) {
      const created = await fhirCreate<AccessPolicy>('AccessPolicy', practicePolicy());
      return { reference: `AccessPolicy/${created.id}` };
    }
    if (!isPolicyCurrent(stored)) {
      await fhirUpdate<AccessPolicy>('AccessPolicy', stored.id as string, { ...practicePolicy(), id: stored.id });
    }
    return { reference: `AccessPolicy/${stored.id}` };
  })().catch((err) => {
    policyRef = undefined;
    throw err;
  });
  return policyRef;
}

export function practiceAccounts(practiceId: string): Reference[] {
  return [{ reference: `Organization/${practiceId}` }];
}

/**
 * The resource to create, placed in the practice. Always pass the session's practice (or the
 * Appointment's, for writes without a user), never anything from the request: the policy does not
 * stop an admin client from writing another practice's account. Replaces any `meta` it had.
 */
export function inPractice<T extends Resource>(resource: T, accounts: Reference[] | string): T {
  const list = typeof accounts === 'string' ? practiceAccounts(accounts) : accounts;
  if (!list.length || list.some((a) => !a.reference?.startsWith('Organization/'))) {
    throw new Error('A practice record needs its practice Organization');
  }
  return { ...resource, meta: { accounts: list } };
}

/** The practice accounts an existing record carries (an Appointment, for confirmation writes). */
export function accountsOf(resource: Resource | undefined): Reference[] {
  return (resource?.meta?.accounts ?? []).filter((a) => a.reference?.startsWith('Organization/'));
}

async function setAccounts(path: string, practiceId: string, propagate = false): Promise<void> {
  const res = await medplumFetch(`/fhir/R4/${path}/$set-accounts`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/fhir+json' },
    body: JSON.stringify({
      resourceType: 'Parameters',
      parameter: [
        { name: 'accounts', valueReference: { reference: `Organization/${practiceId}` } },
        ...(propagate ? [{ name: 'propagate', valueBoolean: true }] : []),
      ],
    }),
  });
  if (!res.ok) throw new Error(`$set-accounts error: ${res.status}`);
}

/** Creates the practice Organization, inside its own compartment so its members can read it. */
export async function createPractice(name: string): Promise<Organization> {
  const org = await fhirCreate<Organization>('Organization', { resourceType: 'Organization', name });
  await setAccounts(`Organization/${org.id}`, org.id as string);
  return org;
}

/** Assigns an existing resource (and, for a Patient, its compartment) to a practice. Admin only. */
export function assignToPractice(reference: string, practiceId: string, propagate = false): Promise<void> {
  return setAccounts(reference, practiceId, propagate);
}

export class EmailTakenError extends Error {
  constructor() {
    super('E-mail já cadastrado');
  }
}

/**
 * Creates a practice member: a Practitioner in the practice compartment, a Medplum User with
 * this password, and a ProjectMembership granting the practice policy. No invite e-mail is sent.
 * Pass `profile` to attach a Practitioner that already exists (dev migration).
 */
export async function inviteMember(params: {
  practiceId: string;
  name: string;
  email: string;
  password: string;
  extension: Extension[];
  profile?: Practitioner;
}): Promise<{ practitioner: Practitioner; membership: ProjectMembership }> {
  const projectId = process.env.MEDPLUM_PROJECT_ID!;
  const policy = await practicePolicyRef();

  const practitioner =
    params.profile ??
    (await fhirCreate<Practitioner>('Practitioner', {
      resourceType: 'Practitioner',
      meta: { accounts: practiceAccounts(params.practiceId) },
      name: [{ text: params.name }],
      telecom: [{ system: 'email', value: params.email }],
      extension: params.extension,
    }));

  const [firstName, ...rest] = params.name.trim().split(/\s+/);
  const res = await medplumFetch(`/admin/projects/${projectId}/invite`, {
    method: 'POST',
    body: JSON.stringify({
      resourceType: 'Practitioner',
      firstName,
      lastName: rest.join(' ') || firstName,
      email: params.email,
      password: params.password,
      // Project-scoped: a server-scoped invite reuses any existing Medplum User with this e-mail
      // and ignores the password given here.
      scope: 'project',
      sendEmail: false,
      membership: {
        profile: { reference: `Practitioner/${practitioner.id}` },
        access: [
          {
            policy,
            parameter: [{ name: 'practice', valueReference: { reference: `Organization/${params.practiceId}` } }],
          },
        ],
      },
    }),
  });
  const membership = res.ok ? ((await res.json()) as ProjectMembership) : undefined;
  // A membership without a policy has full project access: never keep one.
  const hasPolicy = membership?.access?.some((a) => a.policy?.reference === policy.reference);
  if (membership?.id && !hasPolicy) await fhirDelete('ProjectMembership', membership.id);
  if (!membership || !hasPolicy) {
    // Leave nothing behind that would make the e-mail look taken on the next attempt.
    if (!params.profile) await fhirDelete('Practitioner', practitioner.id as string).catch(() => undefined);
    if (res.status === 409) throw new EmailTakenError();
    throw new Error(res.ok ? 'Medplum invite returned a membership without the practice policy' : `Medplum invite error: ${res.status}`);
  }
  return { practitioner, membership };
}

/** The practice a membership is granted, from its `practice` access parameter. */
export function practiceIdOf(membership: ProjectMembership | undefined): string | undefined {
  for (const access of membership?.access ?? []) {
    const ref = access.parameter?.find((p) => p.name === 'practice')?.valueReference?.reference;
    if (ref?.startsWith('Organization/')) return ref.slice('Organization/'.length);
  }
  return undefined;
}
