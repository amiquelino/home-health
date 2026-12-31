import { NextRequest, NextResponse } from 'next/server';
import { withAuth } from '@/lib/with-auth';
import { fhirSearch, fhirCreate } from '@/lib/medplum-client';
import { inPractice } from '@/lib/practice';
import { requestedPractitionerIds } from '@/lib/team-scope';
import { toFHIRPatient, fromFHIRPatient } from '@hh/fhir';
import { isValidCPF } from '@hh/core';
import type { Patient } from '@medplum/fhirtypes';

export const GET = withAuth(async (req: NextRequest, session) => {
  const q = req.nextUrl.searchParams.get('q') ?? '';
  const practitionersParam = req.nextUrl.searchParams.get('practitioners');
  const practitionerIdParam = req.nextUrl.searchParams.get('practitionerId');

  // Owner with ?practitioners=all: search across all team members' patients
  if (practitionersParam === 'all' && session.user.role === 'owner') {
    const teamIds = await requestedPractitionerIds(session, 'all');
    const results = await Promise.all(
      teamIds.map(pid => {
        const params: Record<string, string> = {
          _sort: '-_lastUpdated',
          _count: '50',
          'general-practitioner': `Practitioner/${pid}`,
        };
        if (q) params.name = q;
        return fhirSearch<Patient>('Patient', params, session.user.projectId);
      })
    );
    const seen = new Set<string>();
    const patients = results.flat().filter(p => {
      if (seen.has(p.id!)) return false;
      seen.add(p.id!);
      return true;
    });
    return NextResponse.json(patients.map(fromFHIRPatient));
  }

  // Default: filter by the specific practitioner (own or explicit override for owner)
  // An owner may look at one team member's patients; an id outside the team gets an empty list.
  const [practitionerId] = practitionerIdParam
    ? await requestedPractitionerIds(session, practitionerIdParam)
    : [session.user.practitionerId];
  if (!practitionerId) return NextResponse.json([]);

  const params: Record<string, string> = {
    _sort: '-_lastUpdated',
    _count: '50',
    'general-practitioner': `Practitioner/${practitionerId}`,
  };
  if (q) params.name = q;

  const patients = await fhirSearch<Patient>('Patient', params, session.user.projectId);
  return NextResponse.json(patients.map(fromFHIRPatient));
});

export const POST = withAuth(async (req: NextRequest, session) => {
  const body = await req.json();
  const { name, phone, cpf, email, birthDate, notes } = body;

  if (!name?.trim()) return NextResponse.json({ error: 'Nome é obrigatório' }, { status: 400 });
  if (!phone?.trim()) return NextResponse.json({ error: 'Telefone é obrigatório' }, { status: 400 });
  if (cpf && !isValidCPF(cpf)) return NextResponse.json({ error: 'CPF inválido' }, { status: 400 });

  const fhirPatient = toFHIRPatient(
    { id: '', name, phone, cpf, email, birthDate, notes, createdAt: '' },
    session.user.practitionerId,
  );
  const created = await fhirCreate<Patient>('Patient', inPractice(fhirPatient, session.user.practiceId), session.user.projectId);
  return NextResponse.json(fromFHIRPatient(created), { status: 201 });
});
