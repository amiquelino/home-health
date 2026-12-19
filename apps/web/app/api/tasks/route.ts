import { NextResponse } from 'next/server';
import type { Appointment, Task } from '@medplum/fhirtypes';
import { CONFIRMATION_TASK_LABELS, CONFIRMATION_TASK_SYSTEM, findPatientParticipant, type ConfirmationTaskCode } from '@hh/fhir';
import { withAuth } from '@/lib/with-auth';
import { fhirSearch } from '@/lib/medplum-client';

export interface PendingTask {
  id: string;
  versionId?: string;
  reason: ConfirmationTaskCode;
  reasonLabel: string;
  appointmentId?: string;
  patientId?: string;
  patientName: string;
  start?: string;
  authoredOn?: string;
}

export const GET = withAuth(async (_req, session) => {
  // `_include` brings each Task's Appointment in the same round trip instead of one GET per row.
  const resources = await fhirSearch<Task | Appointment>(
    'Task',
    {
      // Filtered to confirmation Tasks below, by Task.code, rather than with a system-only `code`
      // search whose server-side handling we haven't verified.
      status: 'requested',
      _include: 'Task:focus',
      _sort: '-authored-on',
      _count: '100',
    },
    session.user.projectId
  );

  const appointments = new Map<string, Appointment>();
  for (const r of resources) {
    if (r.resourceType === 'Appointment' && r.id) appointments.set(r.id, r);
  }

  const tasks: PendingTask[] = [];
  for (const r of resources) {
    if (r.resourceType !== 'Task' || !r.id) continue;
    const reason = r.code?.coding?.find((c) => c.system === CONFIRMATION_TASK_SYSTEM)?.code as ConfirmationTaskCode | undefined;
    if (!reason || !(reason in CONFIRMATION_TASK_LABELS)) continue;

    const appointmentId = r.focus?.reference?.split('/')[1];
    const appointment = appointmentId ? appointments.get(appointmentId) : undefined;
    const patient = appointment ? findPatientParticipant(appointment) : undefined;

    tasks.push({
      id: r.id,
      versionId: r.meta?.versionId,
      reason,
      reasonLabel: CONFIRMATION_TASK_LABELS[reason],
      appointmentId,
      patientId: patient?.actor?.reference?.split('/')[1],
      patientName: patient?.actor?.display ?? '',
      start: appointment?.start,
      authoredOn: r.authoredOn,
    });
  }

  return NextResponse.json(tasks);
});
