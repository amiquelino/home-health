/**
 * Dev only: two-practice isolation check against a running app and the local Medplum (#48).
 *
 *   npm run check:tenancy --workspace=@hh/web          # app at APP_URL, default http://localhost:3000
 *
 * Signs up two practices through the app, signs in for real, creates data in practice A and
 * checks that practice B, and A's team member, only reach what they should. Each run creates new
 * fictional users and records; nothing is cleaned up. Exits 1 on any failure.
 */
import { assertLocalMedplum, BASE, client, PROJECT_ID, serviceToken } from './medplum-dev';

const APP = (process.env.APP_URL ?? 'http://localhost:3000').replace(/\/$/, '');
const PLAN_EXT = 'https://homehealth.com.br/fhir/StructureDefinition/subscription-plan';

type Res = { s: number; j: unknown };
type Json = Record<string, unknown>;

async function login(email: string, password: string): Promise<string | undefined> {
  const jar = new Map<string, string>();
  const keep = (res: Response) => {
    for (const c of res.headers.getSetCookie()) {
      const [kv] = c.split(';');
      const i = kv.indexOf('=');
      jar.set(kv.slice(0, i), kv.slice(i + 1));
    }
  };
  const cookie = () => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
  const csrf = await fetch(`${APP}/api/auth/csrf`);
  keep(csrf);
  const { csrfToken } = (await csrf.json()) as { csrfToken: string };
  const res = await fetch(`${APP}/api/auth/callback/credentials`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: cookie() },
    body: new URLSearchParams({ csrfToken, email, password, callbackUrl: `${APP}/home` }),
  });
  keep(res);
  const token = jar.get('authjs.session-token');
  return token ? `authjs.session-token=${token}` : undefined;
}

async function api(cookie: string | undefined, method: string, path: string, body?: unknown): Promise<Res> {
  const res = await fetch(APP + path, {
    method,
    redirect: 'manual',
    headers: { 'content-type': 'application/json', ...(cookie && { cookie }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let j: unknown = text;
  try {
    j = JSON.parse(text);
  } catch {
    // not JSON (redirect or HTML)
  }
  return { s: res.status, j };
}

let failures = 0;
function check(what: string, ok: boolean, res?: Res): void {
  if (!ok) failures++;
  const info = res ? ` (${res.s}${Array.isArray(res.j) ? `, ${res.j.length} items` : ''})` : '';
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}${info}`);
}
const list = (r: Res): Json[] => (Array.isArray(r.j) ? (r.j as Json[]) : []);
const denied = (r: Res) => r.s === 404 || r.s === 403 || (r.s === 200 && list(r).length === 0 && Array.isArray(r.j));

async function main(): Promise<void> {
  assertLocalMedplum();
  const serviceBearer = await serviceToken();
  const medplum = client(serviceBearer);
  const tag = Date.now();
  const password = `senha-${tag}`;

  async function signup(name: string, email: string): Promise<{ id: string; cookie: string }> {
    const res = await api(undefined, 'POST', '/api/users', { name, email, password });
    if (res.s !== 201) throw new Error(`signup failed: ${res.s}`);
    const id = (res.j as { id: string }).id;
    // The starter plan allows one professional: move to clinic, as a paid upgrade would.
    const p = await medplum<{ extension?: { url: string }[] }>('GET', `/fhir/R4/Practitioner/${id}`);
    await medplum('PUT', `/fhir/R4/Practitioner/${id}`, {
      ...p,
      extension: [...(p.extension ?? []).filter((e) => e.url !== PLAN_EXT), { url: PLAN_EXT, valueString: 'clinic' }],
    });
    const cookie = await login(email, password);
    if (!cookie) throw new Error('sign-in after signup failed');
    return { id, cookie };
  }

  console.log('-- sign-in');
  const aEmail = `clinica.a.${tag}@exemplo.com.br`;
  const a = await signup('Dra. Clínica A', aEmail);
  const b = await signup('Dr. Clínica B', `clinica.b.${tag}@exemplo.com.br`);
  check('wrong password is refused', !(await login(aEmail, 'senha-errada-123')));
  check('signup with a taken e-mail is a 409', (await api(undefined, 'POST', '/api/users', { name: 'X', email: aEmail, password })).s === 409);
  const sa = (await api(a.cookie, 'GET', '/api/auth/session')).j as { user?: Json };
  const sb = (await api(b.cookie, 'GET', '/api/auth/session')).j as { user?: Json };
  check('each practice has its own Organization', !!sa.user?.practiceId && sa.user.practiceId !== sb.user?.practiceId);

  const memberEmail = `equipe.a.${tag}@exemplo.com.br`;
  const inv = await api(a.cookie, 'POST', '/api/team', { name: 'Dr. Equipe A', email: memberEmail, password });
  check('owner A invites a team member', inv.s === 201, inv);
  const memberId = (inv.j as { id: string }).id;
  const m = await login(memberEmail, password);
  check('team member signs in', !!m);

  console.log('-- practice A data');
  const own = await api(a.cookie, 'POST', '/api/patients', { name: `Paciente A ${tag}`, phone: '11999990001' });
  const shared = await api(a.cookie, 'POST', '/api/patients', { name: `Paciente equipe ${tag}`, phone: '11999990002' });
  const ownId = (own.j as { id: string }).id;
  const sharedId = (shared.j as { id: string }).id;
  const appt = await api(a.cookie, 'POST', '/api/appointments', {
    patientId: ownId,
    start: '2027-03-01T13:00:00.000Z',
    end: '2027-03-01T14:00:00.000Z',
  });
  const apptId = (appt.j as { id: string }).id;
  const booked = await api(a.cookie, 'POST', '/api/appointments', {
    patientId: sharedId,
    practitionerId: memberId,
    start: '2027-03-02T13:00:00.000Z',
    end: '2027-03-02T14:00:00.000Z',
  });
  const note = await api(a.cookie, 'POST', '/api/soap', { patientId: ownId, subjective: 'Relato fictício' });
  check('owner A creates patients, appointments and a note', own.s === 201 && shared.s === 201 && appt.s === 201 && booked.s === 201 && note.s === 201);

  console.log('-- records carry the practice');
  const practiceA = `Organization/${sa.user?.practiceId}`;
  const accounts = async (ref: string) =>
    ((await medplum<{ meta?: { accounts?: { reference?: string }[] } }>('GET', `/fhir/R4/${ref}`)).meta?.accounts ?? []).map(
      (x) => x.reference
    );
  const noteId = (note.j as { id: string }).id;
  for (const [what, ref] of [
    ['patient', `Patient/${ownId}`],
    ['appointment', `Appointment/${apptId}`],
    ['note', `ClinicalImpression/${noteId}`],
    ['owner', `Practitioner/${a.id}`],
    ['team member', `Practitioner/${memberId}`],
  ] as const) {
    const acc = await accounts(ref);
    check(`${what} is in practice A only`, acc.length === 1 && acc[0] === practiceA);
  }

  console.log('-- payment settings');
  let r = await api(a.cookie, 'PUT', '/api/settings/payment', { type: 'asaas', apiKey: `chave-ficticia-${tag}` });
  check('owner A saves a payment provider key', r.s === 200, r);
  const prac = await medplum<{ extension?: { url: string }[] }>('GET', `/fhir/R4/Practitioner/${a.id}`);
  check('the key is not on the Practitioner', !(prac.extension ?? []).some((e) => e.url.endsWith('/payment-provider-key')));
  r = await api(a.cookie, 'GET', '/api/settings/payment');
  check('owner A sees the provider configured', (r.j as { configured?: boolean }).configured === true, r);
  r = await api(b.cookie, 'GET', '/api/settings/payment');
  check('owner B does not', (r.j as { configured?: boolean }).configured === false, r);

  console.log('-- practice B against practice A');
  const aTeam = `${a.id},${memberId}`;
  r = await api(b.cookie, 'GET', `/api/patients/${ownId}`);
  check('B cannot open an A patient', denied(r), r);
  r = await api(b.cookie, 'PUT', `/api/patients/${ownId}`, { name: 'X', phone: '11999999999' });
  check('B cannot edit an A patient', denied(r), r);
  r = await api(b.cookie, 'GET', `/api/appointments?patientId=${ownId}`);
  check('B gets no appointments for an A patient', denied(r), r);
  r = await api(b.cookie, 'GET', `/api/appointments?practitioners=${aTeam}&from=2027-01-01T00:00:00Z&to=2027-12-31T00:00:00Z`);
  check('B gets no appointments for A practitioners', denied(r), r);
  r = await api(b.cookie, 'GET', `/api/patients?practitionerId=${a.id}`);
  check('B gets no patients for an A practitioner', denied(r), r);
  r = await api(b.cookie, 'GET', `/api/billing/summary?practitioners=${aTeam}&year=2027&month=3`);
  const bill = r.j as { appointmentsCount?: number; charges?: unknown[] };
  check('B gets no A billing', r.s !== 200 || (bill.appointmentsCount === 0 && (bill.charges ?? []).length === 0), r);
  r = await api(b.cookie, 'PATCH', `/api/appointments/${apptId}`, {});
  check('B cannot change an A appointment', denied(r), r);
  r = await api(b.cookie, 'POST', `/api/appointments/${apptId}/send-reminder`);
  check('B cannot send an A reminder', denied(r), r);
  r = await api(b.cookie, 'POST', '/api/appointments', { patientId: ownId, start: '2027-03-03T13:00:00Z', end: '2027-03-03T14:00:00Z' });
  check('B cannot book an A patient', denied(r), r);
  r = await api(b.cookie, 'POST', '/api/soap', { patientId: ownId, subjective: 'x' });
  check('B cannot write a note for an A patient', denied(r), r);
  r = await api(b.cookie, 'DELETE', `/api/team/${memberId}`);
  check('B cannot remove an A team member', denied(r), r);
  r = await api(b.cookie, 'GET', '/api/tasks');
  check('B sees no A Pendências', r.s === 200 && list(r).length === 0, r);

  r = await api(b.cookie, 'GET', `/patients/${ownId}`);
  check("B's patient page for an A patient is not found", r.s === 404, r);

  console.log('-- Medplum enforces the practice, without the app checks');
  const asB = async (path: string) => {
    const res = await fetch(`${BASE}/fhir/R4/${path}`, {
      headers: {
        Authorization: `Bearer ${serviceBearer}`,
        'X-Medplum-Project': PROJECT_ID,
        'X-Medplum-On-Behalf-Of': `ProjectMembership/${sb.user?.membershipId}`,
      },
    });
    return { s: res.status, j: (await res.json()) as { entry?: unknown[] } };
  };
  r = await asB(`Patient/${ownId}`);
  check('B reads an A patient by id: not found', r.s === 404, r);
  r = await asB(`Appointment?patient=Patient/${ownId}`);
  check('B searches A appointments: none', r.s === 200 && !((r.j as { entry?: unknown[] }).entry ?? []).length, r);
  r = await asB(`ClinicalImpression?subject=Patient/${ownId}`);
  check('B searches A notes: none', r.s === 200 && !((r.j as { entry?: unknown[] }).entry ?? []).length, r);
  r = await asB(`Basic`);
  check('B lists payment settings: refused or none', r.s === 403 || !((r.j as { entry?: unknown[] }).entry ?? []).length, r);

  console.log('-- practice A team member');
  r = await api(m, 'GET', `/api/patients/${ownId}`);
  check("member cannot open the owner's own patient", denied(r), r);
  r = await api(m, 'GET', `/api/patients/${sharedId}`);
  check('member opens a patient booked with them', r.s === 200, r);
  r = await api(m, 'GET', `/api/appointments?practitioners=${a.id}&from=2027-01-01T00:00:00Z&to=2027-12-31T00:00:00Z`);
  check("member's ?practitioners= returns only their own", r.s === 200 && list(r).every((x) => x.practitionerId === memberId), r);

  console.log('-- practice A owner');
  r = await api(a.cookie, 'GET', `/api/patients/${ownId}`);
  check('owner opens their patient', r.s === 200, r);
  r = await api(a.cookie, 'GET', '/api/patients?practitioners=all');
  check('owner lists both patients', r.s === 200 && list(r).length === 2, r);
  r = await api(a.cookie, 'GET', '/api/appointments?practitioners=all&from=2027-01-01T00:00:00Z&to=2027-12-31T00:00:00Z');
  check("owner sees the team's appointments", r.s === 200 && list(r).length === 2, r);
  r = await api(a.cookie, 'PUT', `/api/patients/${ownId}`, { name: `Paciente A ${tag}`, phone: '11999990001' });
  check('owner edits their patient', r.s === 200, r);
  r = await api(a.cookie, 'GET', `/api/patients?q=${encodeURIComponent(`Paciente A ${tag}`)}`);
  check('the patient stays listed after an edit', r.s === 200 && list(r).some((x) => x.id === ownId), r);

  console.log('-- removal');
  r = await api(m, 'GET', `/api/patients/${sharedId}`);
  check('member session works before removal', r.s === 200, r);
  r = await api(a.cookie, 'DELETE', `/api/team/${memberId}`);
  check('owner removes the team member', r.s === 200, r);
  r = await api(m, 'GET', `/api/patients/${sharedId}`);
  check("the removed member's open session is cut off", r.s !== 200, r);
  check('removed member can no longer sign in', !(await login(memberEmail, password)));

  console.log(failures ? `${failures} FAILED` : 'all passed');
  if (failures) process.exit(1);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
