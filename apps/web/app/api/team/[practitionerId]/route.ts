import { NextRequest, NextResponse } from 'next/server';
import { withAuth } from '@/lib/with-auth';
import { asService, fhirGet, fhirUpdate } from '@/lib/medplum-client';
import { isTeamMemberOf } from '@/lib/team-scope';
import { deactivateMembership } from '@/lib/users';
import { setExtension } from '@hh/fhir';
import type { Practitioner } from '@medplum/fhirtypes';

export const DELETE = withAuth(async (
  _req: NextRequest,
  session,
  context,
) => {
  if (session.user.role !== 'owner') {
    return NextResponse.json({ error: 'Apenas o proprietário pode remover profissionais' }, { status: 403 });
  }

  const { practitionerId } = await context!.params;

  if (practitionerId === session.user.practitionerId) {
    return NextResponse.json({ error: 'Não é possível remover o proprietário' }, { status: 400 });
  }

  const practitioner = await fhirGet<Practitioner>('Practitioner', practitionerId, session.user.projectId).catch(
    () => undefined
  );

  // Only the owner's own team: every practice's practitioners share the project.
  if (!practitioner || !isTeamMemberOf(practitioner, session.user.practitionerId)) {
    return NextResponse.json({ error: 'Profissional não encontrado' }, { status: 404 });
  }

  // Soft delete: mark as inactive
  const exts = [...(practitioner.extension ?? [])];
  setExtension(exts, 'SUBSCRIPTION_STATUS', 'cancelled');

  // Practitioner is read-only to users (practice policy); the route has checked the session.
  await asService(() =>
    fhirUpdate<Practitioner>(
      'Practitioner',
      practitionerId,
      { ...practitioner, active: false, extension: exts },
      session.user.projectId,
    )
  );

  await deactivateMembership(practitionerId);

  return NextResponse.json({ ok: true });
});
