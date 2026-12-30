/**
 * Dev only: shared helpers for scripts that talk to the local Medplum server. Reads
 * MEDPLUM_BASE_URL, MEDPLUM_CLIENT_ID, MEDPLUM_CLIENT_SECRET and MEDPLUM_PROJECT_ID (.env.local).
 */
export const BASE = (process.env.MEDPLUM_BASE_URL ?? 'http://localhost:8103/').replace(/\/$/, '');
export const PROJECT_ID = process.env.MEDPLUM_PROJECT_ID ?? '';

export function assertLocalMedplum(): void {
  const host = new URL(BASE).hostname;
  if (host !== 'localhost' && host !== '127.0.0.1') {
    console.error(`Refusing to run against ${host}: these scripts are for the local Medplum only.`);
    process.exit(1);
  }
  if (!PROJECT_ID || !process.env.MEDPLUM_CLIENT_ID || !process.env.MEDPLUM_CLIENT_SECRET) {
    console.error('MEDPLUM_PROJECT_ID, MEDPLUM_CLIENT_ID and MEDPLUM_CLIENT_SECRET must be set (apps/web/.env.local).');
    process.exit(1);
  }
}

export async function serviceToken(): Promise<string> {
  const res = await fetch(`${BASE}/oauth2/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: process.env.MEDPLUM_CLIENT_ID as string,
      client_secret: process.env.MEDPLUM_CLIENT_SECRET as string,
    }),
  });
  if (!res.ok) throw new Error(`token: HTTP ${res.status}`);
  return ((await res.json()) as { access_token: string }).access_token;
}

export function client(token: string) {
  return async function call<T = Record<string, unknown>>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await fetch(`${BASE}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        'content-type': 'application/fhir+json',
        'X-Medplum-Project': PROJECT_ID,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`${method} ${path.split('?')[0]}: HTTP ${res.status} ${text.slice(0, 200)}`);
    return (text ? JSON.parse(text) : undefined) as T;
  };
}

/** Every entry of a search, following `next` links. */
export async function searchAll<T>(call: ReturnType<typeof client>, path: string): Promise<T[]> {
  const out: T[] = [];
  let next: string | undefined = path;
  while (next) {
    const bundle: { entry?: { resource: T }[]; link?: { relation: string; url: string }[] } = await call('GET', next);
    out.push(...(bundle.entry ?? []).map((e) => e.resource));
    const url: string | undefined = bundle.link?.find((l) => l.relation === 'next')?.url;
    next = url ? new URL(url).pathname + new URL(url).search : undefined;
  }
  return out;
}
