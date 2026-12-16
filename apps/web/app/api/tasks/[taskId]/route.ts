import { NextRequest, NextResponse } from 'next/server';
import type { Task } from '@medplum/fhirtypes';
import { CONFIRMATION_TASK_SYSTEM } from '@hh/fhir';
import { withAuth } from '@/lib/with-auth';
import { fhirGet, fhirUpdate, VersionConflictError } from '@/lib/medplum-client';

/** Marks a confirmation follow-up as resolved. Only confirmation Tasks — not a generic Task editor. */
export const PATCH = withAuth(async (req: NextRequest, session, context) => {
  const { taskId } = await context!.params;
  const body = (await req.json().catch(() => ({}))) as { versionId?: string };
  const projectId = session.user.projectId;

  let task: Task;
  try {
    task = await fhirGet<Task>('Task', taskId, projectId);
  } catch {
    return NextResponse.json({ error: 'Pendência não encontrada' }, { status: 404 });
  }
  if (!task.code?.coding?.some((c) => c.system === CONFIRMATION_TASK_SYSTEM)) {
    return NextResponse.json({ error: 'Pendência não encontrada' }, { status: 404 });
  }
  if (task.status === 'completed') {
    return NextResponse.json({ ok: true });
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

  return NextResponse.json({ ok: true });
});
