import 'server-only';
import type { Appointment, Patient, Practitioner } from '@medplum/fhirtypes';
import type { Session } from 'next-auth';
import { HH_EXT } from '@hh/fhir';
import { fhirSearch, fhirSearchAll } from './medplum-client';

/**
 * Every practice shares one Medplum project and the app reads it with one service client, so
 * these checks are the tenant boundary until #48 moves it into Medplum access policies. Every
 * route that takes a resource id or a practitioner list from the request must go through them.
 */

/** True when this Practitioner is an active member of `ownerId`'s team. */
export function isTeamMemberOf(practitioner: Practitioner, ownerId: string): boolean {
  return (
    practitioner.active !== false &&
    practitioner.extension?.some((e) => e.url === HH_EXT.OWNER_ID && e.valueString === ownerId) === true
  );
}

/** The signed-in owner's active team, themselves first. Reads every page: practices share one list. */
export async function teamOf(session: Session): Promise<Practitioner[]> {
  const self = session.user.practitionerId;
  const all = await fhirSearchAll<Practitioner>('Practitioner', { _count: '1000' }, session.user.projectId);
  const owner = all.find((p) => p.id === self);
  const members = all.filter((p) => p.id && p.id !== self && isTeamMemberOf(p, self));
  return owner ? [owner, ...members] : members;
}

/**
 * Practitioners whose data the signed-in user may see: an owner sees their whole team (themselves
 * plus practitioners whose OWNER_ID is them), anyone else only themselves. See #43.
 */
export async function visiblePractitionerIds(session: Session): Promise<Set<string>> {
  const self = session.user.practitionerId;
  if (session.user.role !== 'owner') return new Set([self]);
  const team = await teamOf(session);
  return new Set([self, ...team.map((p) => p.id as string)]);
}

/**
 * The practitioners a list view should cover: `all` means everyone visible, an explicit list is
 * cut down to the visible ones (ids from another practice are dropped, not an error), and no
 * parameter means the user alone.
 */
export async function requestedPractitionerIds(session: Session, param: string | null): Promise<string[]> {
  if (!param || session.user.role !== 'owner') return [session.user.practitionerId];
  const visible = await visiblePractitionerIds(session);
  if (param === 'all') return [...visible];
  return param.split(',').filter((id) => visible.has(id));
}

/** True when one of the appointment's practitioners is visible to the user. */
export function isAppointmentVisible(appointment: Appointment | undefined, visible: Set<string>): boolean {
  return (
    appointment?.participant?.some((p) => {
      const ref = p.actor?.reference;
      return ref?.startsWith('Practitioner/') === true && visible.has(ref.slice('Practitioner/'.length));
    }) ?? false
  );
}

/** True when the patient is registered to a practitioner visible to the user. */
export function isPatientVisible(patient: Patient | undefined, visible: Set<string>): boolean {
  return (
    patient?.generalPractitioner?.some((ref) => {
      const r = ref.reference;
      return r?.startsWith('Practitioner/') === true && visible.has(r.slice('Practitioner/'.length));
    }) ?? false
  );
}

/**
 * Patient access for a request: registered to a visible practitioner, or booked with one. The
 * second case covers an owner booking their own patient with a team member, who then has to open
 * the record and write the notes.
 */
export async function canAccessPatient(session: Session, patient: Patient | undefined): Promise<boolean> {
  if (!patient?.id) return false;
  const visible = await visiblePractitionerIds(session);
  if (isPatientVisible(patient, visible)) return true;
  const appointments = await fhirSearch<Appointment>(
    'Appointment',
    { patient: `Patient/${patient.id}`, _count: '200' },
    session.user.projectId
  );
  return appointments.some((a) => isAppointmentVisible(a, visible));
}
