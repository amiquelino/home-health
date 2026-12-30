import { NextRequest, NextResponse } from 'next/server';
import { withAuth } from '@/lib/with-auth';
import { fhirGet } from '@/lib/medplum-client';
import { isAppointmentVisible, visiblePractitionerIds } from '@/lib/team-scope';
import { fromFHIRAppointment, getExtension } from '@hh/fhir';
import { SPECIALTY_LABELS, type Specialty } from '@hh/core';
import { buildConfirmationLinks, buildReplyToAddress, mintReminderToken, recordReminderSent } from '@/lib/confirmation';
import { renderReminderEmail } from '@/lib/emailTemplates';
import { getEmailProvider } from '@/lib/email';
import type { Appointment, Patient, Practitioner } from '@medplum/fhirtypes';

export const POST = withAuth(async (
  _req: NextRequest,
  session,
  context,
) => {
  const { appointmentId } = await context!.params;
  const projectId = session.user.projectId;

  const fhirAppointment = await fhirGet<Appointment>('Appointment', appointmentId, projectId).catch(() => undefined);
  if (!fhirAppointment || !isAppointmentVisible(fhirAppointment, await visiblePractitionerIds(session))) {
    return NextResponse.json({ error: 'Consulta não encontrada' }, { status: 404 });
  }
  const appointment = fromFHIRAppointment(fhirAppointment);

  if (appointment.status === 'cancelled') {
    return NextResponse.json({ error: 'Consulta cancelada' }, { status: 400 });
  }

  const patient = await fhirGet<Patient>('Patient', appointment.patientId, projectId);
  const email = patient.telecom?.find((t) => t.system === 'email')?.value;
  if (!email) {
    return NextResponse.json({ error: 'Paciente não tem e-mail cadastrado' }, { status: 400 });
  }

  const practitioner = await fhirGet<Practitioner>('Practitioner', appointment.practitionerId, projectId);
  const specialtyCode = getExtension(practitioner, 'SPECIALTY') as Specialty | undefined;
  const specialty = specialtyCode ? SPECIALTY_LABELS[specialtyCode] : '';

  const token = mintReminderToken({ id: appointmentId, projectId, start: appointment.start });
  const { confirmUrl, rescheduleUrl } = buildConfirmationLinks(token);

  const rendered = renderReminderEmail({
    patientName: appointment.patientName,
    practitionerName: appointment.practitionerName,
    specialty,
    start: appointment.start,
    confirmUrl,
    rescheduleUrl,
  });

  await getEmailProvider().send({
    to: email,
    subject: rendered.subject,
    text: rendered.text,
    html: rendered.html,
    // Inbound replies are matched to this appointment by this address, never by the sender's
    // "From" header. The domain/routing side of this is provider-specific (open decision).
    replyTo: buildReplyToAddress({ id: appointmentId, projectId, start: appointment.start }),
  });

  await recordReminderSent(appointmentId, projectId);

  return NextResponse.json({ ok: true });
});
