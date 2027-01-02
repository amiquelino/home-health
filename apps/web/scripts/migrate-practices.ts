/**
 * Dev only: moves local data from the old model (users are Practitioners with an app password
 * hash, records carry no tenant) to practices. Idempotent; safe to run again.
 *
 *   DEMO_PASSWORD=… npm run migrate:practices --workspace=@hh/web
 *
 * For each owner: creates the practice Organization, gives the owner and team members a Medplum
 * User with DEMO_PASSWORD (old hashes can't be carried over) and a membership with the practice
 * policy, assigns their Practitioners and Patients (with everything in each Patient's compartment)
 * to the practice, and assigns the confirmation Tasks and AuditEvents that only point at an
 * Appointment. Needs the app client to be a project admin (npm run medplum:make-admin).
 */
import type { AccessPolicy, Appointment, Basic, ClinicalImpression, AuditEvent, Organization, Patient, Practitioner, ProjectMembership, Task } from '@medplum/fhirtypes';
import { HH_EXT } from '@hh/fhir';
import { isPolicyCurrent, PAYMENT_SETTINGS_CODE, PRACTICE_POLICY_TAG, practicePolicy } from '../lib/practice-policy';
import { assertLocalMedplum, client, PROJECT_ID, searchAll, serviceToken } from './medplum-dev';

async function main(): Promise<void> {
  const PASSWORD_HASH_EXT = 'https://homehealth.com.br/fhir/StructureDefinition/password-hash';
  const ROLE_EXT = 'https://homehealth.com.br/fhir/StructureDefinition/role';
  const OWNER_EXT = HH_EXT.OWNER_ID;
  const PROJECT_EXT = HH_EXT.PROJECT_ID;

  assertLocalMedplum();
  const password = process.env.DEMO_PASSWORD;
  if (!password || password.length < 8) {
    console.error('Set DEMO_PASSWORD (8+ characters): the password every migrated user signs in with.');
    process.exit(1);
  }

  const call = client(await serviceToken());
  const ext = (p: Practitioner, url: string) => p.extension?.find((e) => e.url === url)?.valueString;
  const accountsOf = (r: { meta?: { accounts?: { reference?: string }[] } }) =>
    (r.meta?.accounts ?? []).map((a) => a.reference).filter(Boolean) as string[];
  const setAccounts = (ref: string, orgId: string, propagate = false) =>
    call('POST', `/fhir/R4/${ref}/$set-accounts`, {
      resourceType: 'Parameters',
      parameter: [
        { name: 'accounts', valueReference: { reference: `Organization/${orgId}` } },
        ...(propagate ? [{ name: 'propagate', valueBoolean: true }] : []),
      ],
    });

  // Policy
  const { system, code } = PRACTICE_POLICY_TAG;
  const policy =
    (await searchAll<AccessPolicy>(call, `/fhir/R4/AccessPolicy?_tag=${encodeURIComponent(`${system}|${code}`)}`))[0] ??
    (await call<AccessPolicy>('POST', '/fhir/R4/AccessPolicy', practicePolicy()));
  if (!isPolicyCurrent(policy)) await call('PUT', `/fhir/R4/AccessPolicy/${policy.id}`, { ...practicePolicy(), id: policy.id });

  const practitioners = await searchAll<Practitioner>(call, '/fhir/R4/Practitioner?_count=1000');
  const memberships = await searchAll<ProjectMembership>(call, '/fhir/R4/ProjectMembership?_count=1000');
  const membershipOf = (id: string) => memberships.find((m) => m.profile?.reference === `Practitioner/${id}`);
  const owners = practitioners.filter((p) => ext(p, ROLE_EXT) === 'owner' || (!ext(p, OWNER_EXT) && ext(p, PASSWORD_HASH_EXT)));

  // Notes saved with an empty field kept a url-only extension, which fails validation on any
  // rewrite (propagation included). Drop those extensions.
  let fixedNotes = 0;
  for (const note of await searchAll<ClinicalImpression>(call, '/fhir/R4/ClinicalImpression?_count=1000')) {
    const extension = (note.extension ?? []).filter((e) => Object.keys(e).some((k) => k.startsWith('value')) || e.extension);
    if (extension.length === (note.extension ?? []).length) continue;
    await call('PUT', `/fhir/R4/ClinicalImpression/${note.id}`, { ...note, extension });
    fixedNotes++;
  }

  let migratedUsers = 0;
  let assignedPatients = 0;
  let fixedDates = 0;
  let movedKeys = 0;
  for (const owner of owners) {
    const team = [owner, ...practitioners.filter((p) => ext(p, OWNER_EXT) === owner.id)];
    const name = owner.name?.[0]?.text ?? 'Consultório';

    // Practice: reuse the one the owner already belongs to.
    let orgId = accountsOf(owner).find((r) => r.startsWith('Organization/'))?.slice('Organization/'.length);
    if (!orgId) {
      const org = await call<Organization>('POST', '/fhir/R4/Organization', { resourceType: 'Organization', name });
      orgId = org.id as string;
      await setAccounts(`Organization/${orgId}`, orgId);
    }

    for (const p of team) {
      // Payment provider settings move to a Basic resource no user can read (lib/payment-settings).
      const type = ext(p, HH_EXT.PAYMENT_PROVIDER_TYPE);
      const key = ext(p, HH_EXT.PAYMENT_PROVIDER_KEY);
      if (type && key) {
        const { system: kindSystem, code: kindCode } = PAYMENT_SETTINGS_CODE;
        const found = await searchAll<Basic>(
          call,
          `/fhir/R4/Basic?code=${encodeURIComponent(`${kindSystem}|${kindCode}`)}&subject=Practitioner/${p.id}`
        );
        if (!found.length) {
          await call('POST', '/fhir/R4/Basic', {
            resourceType: 'Basic',
            meta: { accounts: [{ reference: `Organization/${orgId}` }] },
            code: { coding: [PAYMENT_SETTINGS_CODE] },
            subject: { reference: `Practitioner/${p.id}` },
            extension: [
              { url: HH_EXT.PAYMENT_PROVIDER_TYPE, valueString: type },
              { url: HH_EXT.PAYMENT_PROVIDER_KEY, valueString: key },
            ],
          });
        }
        movedKeys++;
      }

      // Drop the old password hash, project id and payment settings, then put the Practitioner in
      // the practice.
      const dropped = new Set([PASSWORD_HASH_EXT, PROJECT_EXT, HH_EXT.PAYMENT_PROVIDER_TYPE, HH_EXT.PAYMENT_PROVIDER_KEY]);
      const extension = (p.extension ?? []).filter((e) => !dropped.has(e.url));
      if (extension.length !== (p.extension ?? []).length) {
        await call('PUT', `/fhir/R4/Practitioner/${p.id}`, { ...p, extension });
      }
      if (!accountsOf(p).includes(`Organization/${orgId}`)) await setAccounts(`Practitioner/${p.id}`, orgId);

      const email = p.telecom?.find((t) => t.system === 'email')?.value;
      if (!email || membershipOf(p.id as string) || p.active === false) continue;
      const [firstName, ...rest] = (p.name?.[0]?.text ?? email).split(/\s+/);
      const invited = await call('POST', `/admin/projects/${PROJECT_ID}/invite`, {
        resourceType: 'Practitioner',
        firstName,
        lastName: rest.join(' ') || firstName,
        email,
        password,
        scope: 'project',
        sendEmail: false,
        membership: {
          profile: { reference: `Practitioner/${p.id}` },
          access: [
            {
              policy: { reference: `AccessPolicy/${policy.id}` },
              parameter: [{ name: 'practice', valueReference: { reference: `Organization/${orgId}` } }],
            },
          ],
        },
      }).catch((err: Error) => {
        // The e-mail already signs in to this project with another profile: leave it alone.
        if (!err.message.includes('HTTP 409')) throw err;
        console.warn(`skipped Practitioner/${p.id}: its e-mail already belongs to another member`);
        return undefined;
      });
      if (invited) migratedUsers++;
    }

    // Old appointments saved local times with no offset, which Medplum now rejects on any
    // rewrite (propagation included). They were entered as Brasília time.
    for (const p of team) {
      const appts = await searchAll<Appointment>(call, `/fhir/R4/Appointment?actor=Practitioner/${p.id}&_count=1000`);
      for (const a of appts) {
        const fix = (v?: string) => (v && !/(Z|[+-]\d{2}:\d{2})$/.test(v) ? `${v}-03:00` : v);
        if (fix(a.start) === a.start && fix(a.end) === a.end) continue;
        await call('PUT', `/fhir/R4/Appointment/${a.id}`, { ...a, start: fix(a.start), end: fix(a.end) });
        fixedDates++;
      }
    }

    // Patients registered to the team, and everything in their compartment.
    for (const p of team) {
      const patients = await searchAll<Patient>(call, `/fhir/R4/Patient?general-practitioner=Practitioner/${p.id}&_count=1000`);
      for (const patient of patients) {
        if (accountsOf(patient).includes(`Organization/${orgId}`)) continue;
        await setAccounts(`Patient/${patient.id}`, orgId, true);
        assignedPatients++;
      }
    }
  }

  // Patients that lost generalPractitioner (a patient edit used to drop it, fixed in #67): put
  // them back with the practitioner they're booked with, in that practitioner's practice.
  let relinkedPatients = 0;
  const practiceOfPractitioner = new Map<string, string>();
  for (const p of await searchAll<Practitioner>(call, '/fhir/R4/Practitioner?_count=1000')) {
    const org = accountsOf(p).find((r) => r.startsWith('Organization/'));
    if (org && p.id) practiceOfPractitioner.set(p.id, org.slice('Organization/'.length));
  }
  for (const patient of await searchAll<Patient>(call, '/fhir/R4/Patient?general-practitioner:missing=true&_count=1000')) {
    if (accountsOf(patient).length) continue;
    const appts = await searchAll<Appointment>(call, `/fhir/R4/Appointment?patient=Patient/${patient.id}&_count=100`);
    const pracId = appts
      .flatMap((a) => a.participant ?? [])
      .map((x) => x.actor?.reference)
      .find((r) => r?.startsWith('Practitioner/') && practiceOfPractitioner.has(r.slice('Practitioner/'.length)))
      ?.slice('Practitioner/'.length);
    if (!pracId) continue;
    await call('PUT', `/fhir/R4/Patient/${patient.id}`, { ...patient, generalPractitioner: [{ reference: `Practitioner/${pracId}` }] });
    await setAccounts(`Patient/${patient.id}`, practiceOfPractitioner.get(pracId) as string, true);
    relinkedPatients++;
  }

  // Tasks and AuditEvents that point only at an Appointment: take the Appointment's practice.
  const appointmentAccounts = new Map<string, string | undefined>();
  async function practiceOfAppointment(ref: string | undefined): Promise<string | undefined> {
    if (!ref?.startsWith('Appointment/')) return undefined;
    if (!appointmentAccounts.has(ref)) {
      const a = await call('GET', `/fhir/R4/${ref}`).catch(() => undefined);
      appointmentAccounts.set(ref, a ? accountsOf(a).find((r) => r.startsWith('Organization/')) : undefined);
    }
    return appointmentAccounts.get(ref)?.slice('Organization/'.length);
  }
  let assignedOther = 0;
  for (const task of await searchAll<Task>(call, '/fhir/R4/Task?_count=1000')) {
    if (accountsOf(task).length) continue;
    const orgId = await practiceOfAppointment(task.focus?.reference);
    if (orgId) {
      await setAccounts(`Task/${task.id}`, orgId);
      assignedOther++;
    }
  }
  for (const event of await searchAll<AuditEvent>(call, '/fhir/R4/AuditEvent?entity:missing=false&_count=1000')) {
    if (accountsOf(event).length) continue;
    const orgId = await practiceOfAppointment(event.entity?.find((e) => e.what?.reference?.startsWith('Appointment/'))?.what?.reference);
    if (orgId) {
      await setAccounts(`AuditEvent/${event.id}`, orgId);
      assignedOther++;
    }
  }

  console.log(
    `practices: ${owners.length}, users given a Medplum sign-in: ${migratedUsers}, patients assigned: ${assignedPatients}, tasks/audit events assigned: ${assignedOther}, appointment dates fixed: ${fixedDates}, notes fixed: ${fixedNotes}, patients relinked: ${relinkedPatients}, payment settings moved: ${movedKeys}`
  );
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
