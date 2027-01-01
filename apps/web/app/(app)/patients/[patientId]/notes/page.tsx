import { notFound } from 'next/navigation';
import { fhirGet } from '@/lib/medplum-client';
import { canAccessPatient } from '@/lib/team-scope';
import { asSignedInUser } from '@/lib/with-auth';
import { fromFHIRPatient } from '@hh/fhir';
import type { Patient } from '@medplum/fhirtypes';
import { EvolucaoClient } from './EvolucaoClient';

export default async function EvolucaoPage({
  params,
}: {
  params: Promise<{ patientId: string }>;
}) {
  const { patientId } = await params;
  const fhir = await asSignedInUser(async (session) => {
    const found = await fhirGet<Patient>('Patient', patientId, session.user.projectId).catch(() => undefined);
    return found && (await canAccessPatient(session, found)) ? found : undefined;
  });
  if (!fhir) notFound();
  const patientName = fromFHIRPatient(fhir).name;

  return <EvolucaoClient patientId={patientId} patientName={patientName} />;
}
