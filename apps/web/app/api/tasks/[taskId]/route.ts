import { NextRequest, NextResponse } from 'next/server';
import type { Task } from '@medplum/fhirtypes';
import { isStaffOutcome } from '@hh/core';
import { CONFIRMATION_TASK_SYSTEM } from '@hh/fhir';
import { withAuth } from '@/lib/with-auth';
import { fhirGet, fhirUpdate, VersionConflictError } from '@/lib/medplum-client';
import { recordStaffOutcome } from '@/lib/confirmation';

/**
 * Marks a confirmation follow-up as resolved. Only confirmation Tasks — not a generic Task editor.
 * A handoff also needs `outcome` (what the patient wanted): it's what shadow-mode suggestions are
 * measured against.
 */
export const PATCH = withAuth(async (req: NextRequest, session, context) => {
  const { taskId } = await context!.params;
  const body = (await req.json().catch(() => ({}))) as { versionId?: string; outcome?: unknown };
  const projectId = session.user.projectId;

  let task: Task;
  try {
    task = await fhirGet<Task>('Task', taskId, projectId);
  } catch {
    return NextResponse.json({ error: 'Pendência não encontrada' }, { status: 404 });
  }
  const reason = task.code?.coding?.find((c) => c.system === CONFIRMATION_TASK_SYSTEM)?.code;
  if (!reason) {
    return NextResponse.json({ error: 'Pendência não encontrada' }, { status: 404 });
  }
  if (task.status === 'completed') {
    return NextResponse.json({ ok: true });
  }
  if (reason === 'handoff' && !isStaffOutcome(body.outcome)) {
    return NextResponse.json({ error: 'Informe o que o paciente queria.' }, { status: 400 });
  }

  // The version the user saw, so resolving a Task someone else just changed fails loudly.
  const versionId = body.versionId ?? task.meta?.versionId;
  try {
    await fhirUpdate<Task>(
      'Task',
      taskId,
      { ...task, status: 'completed', lastModified: new Date().toISOString() },
      projectId,
      versionId ? `W/"${versionId}"` : undefined
    );
  } catch (err) {
    if (err instanceof VersionConflictError) {
      return NextResponse.json({ error: 'Esta pendência foi alterada. Recarregue a lista.' }, { status: 409 });
    }
    throw err;
  }

  const appointmentId = task.focus?.reference?.split('/')[1];
  if (isStaffOutcome(body.outcome) && appointmentId) {
    await recordStaffOutcome(appointmentId, projectId, body.outcome);
  }

  return NextResponse.json({ ok: true });
});
