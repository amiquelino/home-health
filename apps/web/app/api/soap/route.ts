import { NextRequest, NextResponse } from 'next/server';
import { withAuth } from '@/lib/with-auth';
import { fhirSearch, fhirCreate, fhirGet } from '@/lib/medplum-client';
import { inPractice } from '@/lib/practice';
import { canAccessPatient } from '@/lib/team-scope';
import { toFHIRClinicalImpression, fromFHIRClinicalImpression } from '@hh/fhir';
import type { ClinicalImpression, Patient } from '@medplum/fhirtypes';

export const GET = withAuth(async (req: NextRequest, session) => {
  const patientId = req.nextUrl.searchParams.get('patientId');
  if (!patientId) return NextResponse.json({ error: 'patientId é obrigatório' }, { status: 400 });

  const all = await fhirSearch<ClinicalImpression>(
    'ClinicalImpression',
    {
      subject: `Patient/${patientId}`,
      assessor: `Practitioner/${session.user.practitionerId}`,
      _sort: '-date',
      _count: '50',
    },
    session.user.projectId,
  );

  // Return only evoluções (NOTE_TYPE = 'evolucao' or absent for legacy notes)
  const notes = all.filter(ci => {
    const type = ci.extension?.find(e => e.url.endsWith('/note-type'))?.valueString;
    return !type || type === 'evolucao';
  });

  return NextResponse.json(notes.map(fromFHIRClinicalImpression));
});

export const POST = withAuth(async (req: NextRequest, session) => {
  const body = await req.json();
  const { patientId, appointmentId, date, subjective, objective, assessment, plan } = body;

  if (!patientId) return NextResponse.json({ error: 'Paciente é obrigatório' }, { status: 400 });
  if (!subjective && !objective && !assessment && !plan) {
    return NextResponse.json({ error: 'Preencha pelo menos um campo da evolução' }, { status: 400 });
  }

  const patient = await fhirGet<Patient>('Patient', patientId, session.user.projectId).catch(() => undefined);
  if (!(await canAccessPatient(session, patient))) return NextResponse.json({ error: 'Paciente não encontrado' }, { status: 404 });

  const fhir = toFHIRClinicalImpression({
    patientId,
    practitionerId: session.user.practitionerId,
    appointmentId,
    date: date ?? new Date().toISOString(),
    subjective: subjective ?? '',
    objective: objective ?? '',
    assessment: assessment ?? '',
    plan: plan ?? '',
  });

  const created = await fhirCreate<ClinicalImpression>(
    'ClinicalImpression',
    inPractice(fhir, session.user.practiceId),
    session.user.projectId,
  );

  return NextResponse.json(fromFHIRClinicalImpression(created), { status: 201 });
});
