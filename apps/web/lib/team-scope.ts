import 'server-only';
import type { Appointment, Practitioner } from '@medplum/fhirtypes';
import type { Session } from 'next-auth';
import { HH_EXT } from '@hh/fhir';
import { fhirSearch } from './medplum-client';

/**
 * Practitioners whose data the signed-in user may see: an owner sees their whole team (themselves
 * plus practitioners whose OWNER_ID is them), anyone else only themselves. Every practice shares one
 * Medplum project, so this app-layer scope is the tenant boundary — see #43.
 */
export async function visiblePractitionerIds(session: Session): Promise<Set<string>> {
  const self = session.user.practitionerId;
  if (session.user.role !== 'owner') return new Set([self]);

  const all = await fhirSearch<Practitioner>('Practitioner', { _count: '100' }, session.user.projectId);
  const members = all
    .filter(
      (p) =>
        p.id &&
        p.active !== false &&
        p.extension?.some((e) => e.url === HH_EXT.OWNER_ID && e.valueString === self)
    )
    .map((p) => p.id as string);
  return new Set([self, ...members]);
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
