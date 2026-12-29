import { NextResponse } from 'next/server';
import type { Appointment, Communication, Task } from '@medplum/fhirtypes';
import type { AppointmentStatus } from '@hh/core';
import {
  CONFIRMATION_TASK_LABELS,
  CONFIRMATION_TASK_SYSTEM,
  findPatientParticipant,
  fromFHIRAppointment,
  type ConfirmationTaskCode,
} from '@hh/fhir';
import { withAuth } from '@/lib/with-auth';
import { fhirSearch } from '@/lib/medplum-client';
import { isAppointmentVisible, visiblePractitionerIds } from '@/lib/team-scope';

export interface PendingTask {
  id: string;
  versionId?: string;
  reason: ConfirmationTaskCode;
  reasonLabel: string;
  appointmentId?: string;
  patientId?: string;
  patientName: string;
  start?: string;
  /** The appointment's status now: a reply can have confirmed it after the Task was opened. */
  appointmentStatus?: AppointmentStatus;
  authoredOn?: string;
  /** What the patient wrote, oldest first. */
  replies: { text: string; received?: string }[];
}

export const GET = withAuth(async (_req, session) => {
  const visible = await visiblePractitionerIds(session);
  // `_include` brings each Task's Appointment, and `_revinclude` the replies stored against it, in
  // the same round trip instead of extra GETs per row.
  const resources = await fhirSearch<Task | Appointment | Communication>(
    'Task',
    {
      // Filtered to confirmation Tasks below, by Task.code, rather than with a system-only `code`
      // search whose server-side handling we haven't verified.
      status: 'requested',
      _include: 'Task:focus',
      _revinclude: 'Communication:based-on',
      _sort: '-authored-on',
      _count: '100',
    },
    session.user.projectId
  );

  const appointments = new Map<string, Appointment>();
  for (const r of resources) {
    if (r.resourceType === 'Appointment' && r.id) appointments.set(r.id, r);
  }

  const replies = new Map<string, PendingTask['replies']>();
  for (const r of resources) {
    if (r.resourceType !== 'Communication') continue;
    const text = r.payload?.[0]?.contentString;
    if (!text) continue;
    for (const ref of r.basedOn ?? []) {
      const taskId = ref.reference?.startsWith('Task/') ? ref.reference.slice('Task/'.length) : undefined;
      if (!taskId) continue;
      replies.set(taskId, [...(replies.get(taskId) ?? []), { text, received: r.received }]);
    }
  }

  const tasks: PendingTask[] = [];
  for (const r of resources) {
    if (r.resourceType !== 'Task' || !r.id) continue;
    const reason = r.code?.coding?.find((c) => c.system === CONFIRMATION_TASK_SYSTEM)?.code as ConfirmationTaskCode | undefined;
    if (!reason || !(reason in CONFIRMATION_TASK_LABELS)) continue;

    const appointmentId = r.focus?.reference?.split('/')[1];
    const appointment = appointmentId ? appointments.get(appointmentId) : undefined;
    // Other practices' Tasks live in the same project; also hides a Task whose Appointment didn't come back.
    if (!isAppointmentVisible(appointment, visible)) continue;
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
      appointmentStatus: appointment ? fromFHIRAppointment(appointment).status : undefined,
      authoredOn: r.authoredOn,
      replies: (replies.get(r.id) ?? []).sort((a, b) => (a.received ?? '').localeCompare(b.received ?? '')),
    });
  }

  return NextResponse.json(tasks);
});
