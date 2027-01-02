import 'server-only';
import { AsyncLocalStorage } from 'node:async_hooks';

let _token: string | null = null;
let _tokenExpiry = 0;

const getBase = () => process.env.MEDPLUM_BASE_URL!.replace(/\/$/, '');

async function getServiceToken(): Promise<string> {
  if (_token && Date.now() < _tokenExpiry - 60_000) return _token;

  const res = await fetch(`${getBase()}/oauth2/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: process.env.MEDPLUM_CLIENT_ID!,
      client_secret: process.env.MEDPLUM_CLIENT_SECRET!,
    }),
  });

  if (!res.ok) throw new Error(`Medplum token error: ${res.status}`);
  const data = await res.json();
  _token = data.access_token;
  _tokenExpiry = Date.now() + data.expires_in * 1000;
  return _token!;
}

/**
 * Who a Medplum request acts for. Inside `asMember`, FHIR requests carry
 * `X-Medplum-On-Behalf-Of`, so Medplum applies that membership's practice AccessPolicy. Inside
 * `asService`, they run with the app's own (project admin) rights: only for work no user may do
 * directly (sign-in, invites, payment settings, writes to Practitioner). Outside both, the request
 * has no user (webhooks, public confirmation links, signup) and runs as the service.
 */
type Actor = { membershipId: string } | { service: true };
const actor = new AsyncLocalStorage<Actor>();

export function asMember<T>(membershipId: string, fn: () => Promise<T>): Promise<T> {
  if (!membershipId) throw new Error('asMember needs a membership id');
  return actor.run({ membershipId }, fn);
}

export function asService<T>(fn: () => Promise<T>): Promise<T> {
  return actor.run({ service: true }, fn);
}

export async function medplumFetch(
  path: string,
  init: RequestInit = {},
  projectId?: string,
): Promise<Response> {
  const token = await getServiceToken();
  const current = actor.getStore();
  // On-Behalf-Of only for FHIR: admin routes must act on the app's own account.
  const onBehalfOf =
    current && 'membershipId' in current && path.startsWith('/fhir/R4/')
      ? { 'X-Medplum-On-Behalf-Of': `ProjectMembership/${current.membershipId}` }
      : undefined;
  return fetch(`${getBase()}${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...init.headers,
      Authorization: `Bearer ${token}`,
      'X-Medplum-Project': projectId ?? process.env.MEDPLUM_PROJECT_ID!,
      ...onBehalfOf,
    },
  });
}

export async function fhirGet<T>(
  resourceType: string,
  id: string,
  projectId?: string,
): Promise<T> {
  const res = await medplumFetch(`/fhir/R4/${resourceType}/${id}`, {}, projectId);
  if (!res.ok) throw new Error(`FHIR GET error: ${res.status}`);
  return res.json();
}

export async function fhirSearch<T>(
  resourceType: string,
  params: Record<string, string | string[]>,
  projectId?: string,
): Promise<T[]> {
  const qs = new URLSearchParams();
  for (const [key, val] of Object.entries(params)) {
    if (Array.isArray(val)) {
      val.forEach((v) => qs.append(key, v));
    } else {
      qs.append(key, val);
    }
  }
  const res = await medplumFetch(`/fhir/R4/${resourceType}?${qs}`, {}, projectId);
  if (!res.ok) throw new Error(`FHIR search error: ${res.status}`);
  const bundle = await res.json();
  return bundle.entry?.map((e: { resource: T }) => e.resource) ?? [];
}

/** Like fhirSearch, but follows the Bundle's `next` links until every page is read. */
export async function fhirSearchAll<T>(
  resourceType: string,
  params: Record<string, string | string[]>,
  projectId?: string,
): Promise<T[]> {
  const qs = new URLSearchParams();
  for (const [key, val] of Object.entries(params)) {
    for (const v of Array.isArray(val) ? val : [val]) qs.append(key, v);
  }
  const out: T[] = [];
  let path: string | undefined = `/fhir/R4/${resourceType}?${qs}`;
  for (let page = 0; path && page < 50; page++) {
    const res = await medplumFetch(path, {}, projectId);
    if (!res.ok) throw new Error(`FHIR search error: ${res.status}`);
    const bundle = await res.json();
    out.push(...(bundle.entry?.map((e: { resource: T }) => e.resource) ?? []));
    const next: string | undefined = bundle.link?.find((l: { relation: string }) => l.relation === 'next')?.url;
    path = next ? new URL(next).pathname + new URL(next).search : undefined;
  }
  return out;
}

export async function fhirCreate<T>(
  resourceType: string,
  resource: T,
  projectId?: string,
): Promise<T> {
  const res = await medplumFetch(
    `/fhir/R4/${resourceType}`,
    { method: 'POST', body: JSON.stringify(resource) },
    projectId,
  );
  if (!res.ok) throw new Error(`FHIR create error: ${res.status}`);
  return res.json();
}

export async function fhirDelete(resourceType: string, id: string, projectId?: string): Promise<void> {
  const res = await medplumFetch(`/fhir/R4/${resourceType}/${id}`, { method: 'DELETE' }, projectId);
  if (!res.ok && res.status !== 404 && res.status !== 410) throw new Error(`FHIR delete error: ${res.status}`);
}

/** Thrown by `fhirUpdate` on a 412 when `ifMatch` was given — the resource changed since it was read. */
export class VersionConflictError extends Error {
  constructor(resourceType: string, id: string) {
    super(`FHIR version conflict on ${resourceType}/${id}`);
    this.name = 'VersionConflictError';
  }
}

export async function fhirUpdate<T>(
  resourceType: string,
  id: string,
  resource: T,
  projectId?: string,
  ifMatch?: string,
): Promise<T> {
  const res = await medplumFetch(
    `/fhir/R4/${resourceType}/${id}`,
    {
      method: 'PUT',
      body: JSON.stringify(resource),
      ...(ifMatch && { headers: { 'If-Match': ifMatch } }),
    },
    projectId,
  );
  if (res.status === 412) throw new VersionConflictError(resourceType, id);
  if (!res.ok) throw new Error(`FHIR update error: ${res.status}`);
  return res.json();
}

/**
 * Conditional create: the server only creates the resource if no existing one matches the
 * identifier. Use this instead of search-then-create for idempotent side-effect resources
 * (e.g. the reschedule/review Task) — a repeated webhook delivery or a double click can't
 * create a duplicate.
 */
export async function fhirCreateIfNoneExist<T>(
  resourceType: string,
  resource: T,
  identifierSystem: string,
  identifierValue: string,
  projectId?: string,
): Promise<T> {
  const res = await medplumFetch(
    `/fhir/R4/${resourceType}`,
    {
      method: 'POST',
      body: JSON.stringify(resource),
      headers: { 'If-None-Exist': `identifier=${identifierSystem}|${identifierValue}` },
    },
    projectId,
  );
  if (!res.ok) throw new Error(`FHIR conditional create error: ${res.status}`);
  return res.json();
}
