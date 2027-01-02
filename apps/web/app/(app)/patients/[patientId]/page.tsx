import { notFound } from 'next/navigation';
import { fhirGet } from '@/lib/medplum-client';
import { canAccessPatient } from '@/lib/team-scope';
import { asSignedInUser } from '@/lib/with-auth';
import { fromFHIRPatient } from '@hh/fhir';
import type { Patient } from '@medplum/fhirtypes';
import { PatientDetailClient } from './PatientDetailClient';

export default async function PatientPage({ params }: { params: Promise<{ patientId: string }> }) {
  const { patientId } = await params;
  const fhir = await asSignedInUser(async (session) => {
    const found = await fhirGet<Patient>('Patient', patientId, session.user.projectId).catch(() => undefined);
    return found && (await canAccessPatient(session, found)) ? found : undefined;
  });
  if (!fhir) notFound();

  return <PatientDetailClient patient={fromFHIRPatient(fhir)} />;
}
