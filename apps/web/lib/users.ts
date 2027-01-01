import 'server-only';
import { createHash, randomBytes } from 'node:crypto';
import type { Extension, Practitioner, ProjectMembership } from '@medplum/fhirtypes';
import { HH_EXT } from '@hh/fhir';
import { asService, fhirDelete, fhirGet, fhirSearch, medplumFetch } from './medplum-client';
import { createPractice, EmailTakenError, inviteMember, practiceIdOf } from './practice';

// Users are Medplum Users: Medplum checks the password, and each user's ProjectMembership carries
// the practice AccessPolicy. The Practitioner keeps the app's own fields (role, owner, plan).

const ROLE_EXT = 'https://homehealth.com.br/fhir/StructureDefinition/role';

export interface AppUser {
  id: string;
  name: string;
  email: string;
  practitionerId: string;
  projectId: string;
  membershipId: string;
  practiceId: string;
  role: string;
  createdAt: string;
  subscriptionStatus: string;
  subscriptionPlan: string;
}

const getBase = () => process.env.MEDPLUM_BASE_URL!.replace(/\/$/, '');

/**
 * Signs in through Medplum's password login and returns the membership it resolved to. The
 * short-lived Medplum token is used once, to read the membership, and then revoked: the app's
 * own session carries the membership id, and requests act on its behalf.
 */
async function medplumPasswordLogin(email: string, password: string): Promise<ProjectMembership | null> {
  const verifier = randomBytes(32).toString('base64url');
  const loginRes = await fetch(`${getBase()}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email,
      password,
      clientId: process.env.MEDPLUM_CLIENT_ID,
      projectId: process.env.MEDPLUM_PROJECT_ID,
      scope: 'openid',
      codeChallenge: createHash('sha256').update(verifier).digest('base64url'),
      codeChallengeMethod: 'S256',
    }),
  });
  if (!loginRes.ok) return null;
  const { code } = (await loginRes.json()) as { code?: string };
  // No code: wrong credentials, or a login that needs a project choice (not a practice user).
  if (!code) return null;

  const tokenRes = await fetch(`${getBase()}/oauth2/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      code_verifier: verifier,
      client_id: process.env.MEDPLUM_CLIENT_ID!,
    }),
  });
  if (!tokenRes.ok) return null;
  const { access_token: token } = (await tokenRes.json()) as { access_token?: string };
  if (!token) return null;

  try {
    const meRes = await fetch(`${getBase()}/auth/me`, { headers: { Authorization: `Bearer ${token}` } });
    if (!meRes.ok) return null;
    const me = (await meRes.json()) as { membership?: ProjectMembership };
    if (!me.membership?.id) return null;
    // /auth/me leaves out `access`; the practice parameter is read from the stored membership.
    const id = me.membership.id;
    return await asService(() => fhirGet<ProjectMembership>('ProjectMembership', id));
  } finally {
    await fetch(`${getBase()}/oauth2/logout`, { method: 'POST', headers: { Authorization: `Bearer ${token}` } }).catch(
      () => undefined
    );
  }
}

const ext = (p: Practitioner, url: string) => p.extension?.find((e) => e.url === url)?.valueString;

export async function verifyUser(email: string, password: string): Promise<AppUser | null> {
  const membership = await medplumPasswordLogin(email, password);
  const practiceId = practiceIdOf(membership ?? undefined);
  const profile = membership?.profile?.reference;
  if (!membership?.id || !practiceId || !profile?.startsWith('Practitioner/')) return null;

  const practitioner = await asService(() => fhirGet<Practitioner>('Practitioner', profile.slice('Practitioner/'.length)));
  if (practitioner.active === false) return null;

  return {
    id: practitioner.id!,
    name: practitioner.name?.[0]?.text ?? email,
    email,
    practitionerId: practitioner.id!,
    projectId: process.env.MEDPLUM_PROJECT_ID!,
    membershipId: membership.id,
    practiceId,
    role: ext(practitioner, ROLE_EXT) ?? 'practitioner',
    createdAt: ext(practitioner, HH_EXT.CREATED_AT) ?? practitioner.meta?.lastUpdated ?? new Date().toISOString(),
    subscriptionStatus: ext(practitioner, HH_EXT.SUBSCRIPTION_STATUS) ?? 'trial',
    subscriptionPlan: ext(practitioner, HH_EXT.SUBSCRIPTION_PLAN) ?? 'starter',
  };
}

/** True when a practitioner of any practice already uses this e-mail (so it runs as the service). */
export function isEmailTaken(email: string): Promise<boolean> {
  return asService(async () => {
    const found = await fhirSearch<Practitioner>('Practitioner', { telecom: `email|${email}` });
    return found.length > 0;
  });
}

/**
 * Creates a user. Without `ownerId` this is a signup: a new practice is created and the user
 * owns it. With `ownerId` (and that owner's `practiceId`) the user joins the owner's team.
 */
export function createUser(params: Parameters<typeof createUserAsService>[0]): Promise<AppUser> {
  // Creating Practitioners, Users and memberships is admin work, also when an owner invites.
  return asService(() => createUserAsService(params));
}

async function createUserAsService(params: {
  name: string;
  email: string;
  password: string;
  role?: string;
  ownerId?: string;
  practiceId?: string;
}): Promise<AppUser> {
  if (await isEmailTaken(params.email)) throw new EmailTakenError();

  const role = params.role ?? 'owner';
  const createdAt = new Date().toISOString();
  const subscriptionStatus = role === 'owner' ? 'trial' : 'active';
  const extension: Extension[] = [
    { url: ROLE_EXT, valueString: role },
    { url: HH_EXT.CREATED_AT, valueString: createdAt },
    { url: HH_EXT.SUBSCRIPTION_STATUS, valueString: subscriptionStatus },
  ];
  if (params.ownerId) extension.push({ url: HH_EXT.OWNER_ID, valueString: params.ownerId });

  if (params.ownerId && !params.practiceId) throw new Error('A team member needs the owner’s practice');
  const newPractice = params.practiceId ? undefined : await createPractice(params.name);
  const practiceId = params.practiceId ?? (newPractice?.id as string);

  const { practitioner, membership } = await inviteMember({
    practiceId,
    name: params.name,
    email: params.email,
    password: params.password,
    extension,
  }).catch(async (err) => {
    if (newPractice?.id) await fhirDelete('Organization', newPractice.id).catch(() => undefined);
    throw err;
  });

  return {
    id: practitioner.id!,
    name: params.name,
    email: params.email,
    practitionerId: practitioner.id!,
    projectId: process.env.MEDPLUM_PROJECT_ID!,
    membershipId: membership.id!,
    practiceId,
    role,
    createdAt,
    subscriptionStatus,
    subscriptionPlan: 'starter',
  };
}

export { EmailTakenError };

/** Deactivating a member must also stop their sign-in: the Practitioner flag alone does not. */
export function deactivateMembership(practitionerId: string): Promise<void> {
  return asService(() => deactivateMembershipAsService(practitionerId));
}

// Medplum 5.1 does not refuse an inactive membership under On-Behalf-Of, so every request checks
// it. Cached briefly per process; a removal in this process takes effect at once.
const MEMBERSHIP_TTL_MS = 30_000;
const membershipActive = new Map<string, { active: boolean; until: number }>();

export async function isMembershipActive(membershipId: string): Promise<boolean> {
  const cached = membershipActive.get(membershipId);
  if (cached && cached.until > Date.now()) return cached.active;
  const membership = await asService(() =>
    fhirGet<ProjectMembership>('ProjectMembership', membershipId).catch(() => undefined)
  );
  const active = !!membership && membership.active !== false;
  membershipActive.set(membershipId, { active, until: Date.now() + MEMBERSHIP_TTL_MS });
  return active;
}

async function deactivateMembershipAsService(practitionerId: string): Promise<void> {
  const memberships = await fhirSearch<ProjectMembership>('ProjectMembership', {
    profile: `Practitioner/${practitionerId}`,
  });
  for (const m of memberships) {
    const res = await medplumFetch(`/fhir/R4/ProjectMembership/${m.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/fhir+json' },
      body: JSON.stringify({ ...m, active: false }),
    });
    if (!res.ok) throw new Error(`Medplum membership update error: ${res.status}`);
    if (m.id) membershipActive.set(m.id, { active: false, until: Number.MAX_SAFE_INTEGER });
  }
}
