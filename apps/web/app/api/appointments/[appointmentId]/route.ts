import { NextRequest, NextResponse } from 'next/server';
import { withAuth } from '@/lib/with-auth';
import { fhirGet, fhirUpdate } from '@/lib/medplum-client';
import { isAppointmentVisible, visiblePractitionerIds } from '@/lib/team-scope';
import { fromFHIRAppointment, setExtension } from '@hh/fhir';
import type { Appointment } from '@medplum/fhirtypes';

export const PATCH = withAuth(async (
  req: NextRequest,
  session,
  context,
) => {
  const { appointmentId } = await context!.params;
  const body = await req.json();
  const projectId = session.user.projectId;

  const existing = await fhirGet<Appointment>('Appointment', appointmentId, projectId).catch(() => undefined);
  if (!existing || !isAppointmentVisible(existing, await visiblePractitionerIds(session))) {
    return NextResponse.json({ error: 'Consulta não encontrada' }, { status: 404 });
  }

  const updated: Appointment = {
    ...existing,
    ...(body.status && { status: body.status }),
    ...(body.start && { start: body.start }),
    ...(body.end && { end: body.end }),
    ...(body.notes !== undefined && { comment: body.notes }),
  };

  if (body.price !== undefined || body.paymentStatus !== undefined) {
    const exts = [...(updated.extension ?? [])];
    if (body.price !== undefined) setExtension(exts, 'CHARGE_AMOUNT', String(body.price));
    if (body.paymentStatus !== undefined) setExtension(exts, 'PAYMENT_STATUS', body.paymentStatus);
    updated.extension = exts;
  }

  const result = await fhirUpdate<Appointment>('Appointment', appointmentId, updated, projectId);
  return NextResponse.json(fromFHIRAppointment(result));
});
