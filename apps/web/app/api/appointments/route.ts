import { NextRequest, NextResponse } from 'next/server';
import { withAuth } from '@/lib/with-auth';
import { fhirSearch, fhirCreate, fhirGet } from '@/lib/medplum-client';
import { inPractice } from '@/lib/practice';
import { canAccessPatient, isAppointmentVisible, requestedPractitionerIds, visiblePractitionerIds } from '@/lib/team-scope';
import { toFHIRAppointment, fromFHIRAppointment, getExtension } from '@hh/fhir';
import type { Appointment, Patient, Practitioner } from '@medplum/fhirtypes';

export const GET = withAuth(async (req: NextRequest, session) => {
  const { searchParams } = req.nextUrl;
  const dateFrom = searchParams.get('from');
  const dateTo = searchParams.get('to');
  const practitionersParam = searchParams.get('practitioners');
  const patientIdParam = searchParams.get('patientId');

  const dateFilter: string[] = [];
  if (dateFrom) dateFilter.push(`ge${dateFrom}`);
  if (dateTo) dateFilter.push(`le${dateTo}`);

  // Patient history view: fetch all appointments for a specific patient
  if (patientIdParam) {
    const params: Record<string, string | string[]> = {
      _sort: '-date',
      _count: '200',
      actor: `Patient/${patientIdParam}`,
    };
    if (dateFilter.length) params['date'] = dateFilter;
    const [results, visible] = await Promise.all([
      fhirSearch<Appointment>('Appointment', params, session.user.projectId),
      visiblePractitionerIds(session),
    ]);
    // The patient id comes from the request: keep only this practice's (or user's) appointments.
    return NextResponse.json(results.filter((a) => isAppointmentVisible(a, visible)).map(fromFHIRAppointment));
  }

  const practitionerIds = await requestedPractitionerIds(session, practitionersParam);

  const results = await Promise.all(
    practitionerIds.map(pid => {
      const params: Record<string, string | string[]> = {
        _sort: 'date',
        _count: '200',
        actor: `Practitioner/${pid}`,
      };
      if (dateFilter.length) params['date'] = dateFilter;
      return fhirSearch<Appointment>('Appointment', params, session.user.projectId);
    })
  );

  const appointments = results.flat().map(fromFHIRAppointment);
  appointments.sort((a, b) => a.start.localeCompare(b.start));
  return NextResponse.json(appointments);
});

export const POST = withAuth(async (req: NextRequest, session) => {
  const body = await req.json();
  const { patientId, patientName, start, end, notes, isHomeVisit, homeVisitAddress, practitionerId: bodyPractitionerId } = body;

  if (!patientId) return NextResponse.json({ error: 'Paciente é obrigatório' }, { status: 400 });
  if (!start) return NextResponse.json({ error: 'Data/hora é obrigatória' }, { status: 400 });
  if (!end) return NextResponse.json({ error: 'Duração é obrigatória' }, { status: 400 });

  const patient = await fhirGet<Patient>('Patient', patientId, session.user.projectId).catch(() => undefined);
  if (!(await canAccessPatient(session, patient))) {
    return NextResponse.json({ error: 'Paciente não encontrado' }, { status: 404 });
  }

  let practitionerId = session.user.practitionerId;
  let practitionerName = session.user.name ?? '';

  if (bodyPractitionerId && bodyPractitionerId !== session.user.practitionerId) {
    if (session.user.role !== 'owner') {
      return NextResponse.json({ error: 'Sem permissão' }, { status: 403 });
    }
    // Verify the practitioner belongs to this owner's team
    const visible = await visiblePractitionerIds(session);
    if (!visible.has(bodyPractitionerId)) {
      return NextResponse.json({ error: 'Profissional não encontrado na equipe' }, { status: 403 });
    }
    practitionerId = bodyPractitionerId;
    practitionerName = body.practitionerName ?? '';
  }

  // Read default price from the practitioner's profile
  let finalPrice: number | undefined = body.price !== undefined ? parseFloat(String(body.price)) : undefined;
  if (finalPrice === undefined || isNaN(finalPrice)) {
    try {
      const pract = await fhirGet<Practitioner>('Practitioner', practitionerId, session.user.projectId);
      const raw = getExtension(pract, 'DEFAULT_PRICE');
      if (raw) finalPrice = parseFloat(raw);
    } catch { /* non-fatal */ }
  }

  const fhir = toFHIRAppointment({
    id: '',
    patientId,
    patientName: patientName ?? '',
    practitionerId,
    practitionerName,
    start,
    end,
    status: 'scheduled',
    notes,
    isHomeVisit,
    homeVisitAddress,
    price: finalPrice,
    paymentStatus: finalPrice !== undefined ? 'pending' : undefined,
  });

  const created = await fhirCreate<Appointment>('Appointment', inPractice(fhir, session.user.practiceId), session.user.projectId);
  return NextResponse.json(fromFHIRAppointment(created), { status: 201 });
});
