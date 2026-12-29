import { NextRequest, NextResponse } from 'next/server';
import { withAuth } from '@/lib/with-auth';
import { fhirGet, fhirUpdate } from '@/lib/medplum-client';
import { canAccessPatient } from '@/lib/team-scope';
import { toFHIRPatient, fromFHIRPatient } from '@hh/fhir';
import { isValidCPF } from '@hh/core';
import type { Patient } from '@medplum/fhirtypes';

export const GET = withAuth(async (
  _req: NextRequest,
  session,
  context,
) => {
  const { patientId } = await context!.params;
  const fhir = await fhirGet<Patient>('Patient', patientId, session.user.projectId).catch(() => undefined);
  if (!fhir || !(await canAccessPatient(session, fhir))) return NextResponse.json({ error: 'Paciente não encontrado' }, { status: 404 });
  return NextResponse.json(fromFHIRPatient(fhir));
});

export const PUT = withAuth(async (
  req: NextRequest,
  session,
  context
) => {
  const { patientId } = await context!.params;
  const body = await req.json();
  const { name, phone, cpf, email, birthDate, notes } = body;
  const projectId = session.user.projectId;

  if (!name?.trim()) return NextResponse.json({ error: 'Nome é obrigatório' }, { status: 400 });
  if (!phone?.trim()) return NextResponse.json({ error: 'Telefone é obrigatório' }, { status: 400 });
  if (cpf && !isValidCPF(cpf)) return NextResponse.json({ error: 'CPF inválido' }, { status: 400 });

  const existing = await fhirGet<Patient>('Patient', patientId, projectId).catch(() => undefined);
  if (!existing || !(await canAccessPatient(session, existing))) return NextResponse.json({ error: 'Paciente não encontrado' }, { status: 404 });
  // Keep the practitioner link: it is what places the patient in a practice's lists.
  const updated = {
    ...toFHIRPatient({ id: patientId, name, phone, cpf, email, birthDate, notes, createdAt: '' }),
    generalPractitioner: existing.generalPractitioner,
    meta: existing.meta,
  };
  const result = await fhirUpdate<Patient>('Patient', patientId, updated, projectId);
  return NextResponse.json(fromFHIRPatient(result));
});
