import type { Appointment } from '@medplum/fhirtypes';
import type { HHAppointment, AppointmentStatus } from '@hh/core';
import { HH_EXT, getExtension } from '../extensions';

// 'confirmed' is NOT a status on this map — it's not Appointment.status at all (FHIR R4 has
// no "confirmed" appointment status, and 'arrived' means the patient physically showed up, a
// different event). It's derived instead from the Patient participant's own `status` — see
// `derivePatientParticipantStatus`/`deriveHHStatus` below. This keeps a future real check-in
// flow free to use 'arrived' for what it actually means.
const FHIR_STATUS_MAP: Record<string, AppointmentStatus> = {
  booked: 'scheduled',
  fulfilled: 'completed',
  cancelled: 'cancelled',
  noshow: 'no-show',
};

const HH_TO_FHIR_STATUS: Record<AppointmentStatus, Appointment['status']> = {
  scheduled: 'booked',
  confirmed: 'booked',
  completed: 'fulfilled',
  cancelled: 'cancelled',
  'no-show': 'noshow',
};

/** The Patient participant's FHIR `status` that represents "patient confirmed attendance". */
function derivePatientParticipantStatus(status: AppointmentStatus): NonNullable<Appointment['participant']>[number]['status'] {
  return status === 'confirmed' ? 'accepted' : 'needs-action';
}

function deriveHHStatus(fhir: Appointment, patientParticipantStatus?: string): AppointmentStatus {
  if (fhir.status !== 'booked') {
    return FHIR_STATUS_MAP[fhir.status] ?? 'scheduled';
  }
  return patientParticipantStatus === 'accepted' ? 'confirmed' : 'scheduled';
}

export function toFHIRAppointment(appt: HHAppointment): Appointment {
  const ext: Appointment['extension'] = [];
  if (appt.isHomeVisit) ext.push({ url: HH_EXT.HOME_VISIT, valueString: 'true' });
  if (appt.homeVisitAddress) ext.push({ url: HH_EXT.HOME_VISIT_ADDRESS, valueString: appt.homeVisitAddress });
  if (appt.price !== undefined) ext.push({ url: HH_EXT.CHARGE_AMOUNT, valueString: String(appt.price) });
  if (appt.paymentStatus) ext.push({ url: HH_EXT.PAYMENT_STATUS, valueString: appt.paymentStatus });

  return {
    resourceType: 'Appointment',
    ...(appt.id && { id: appt.id }),
    status: HH_TO_FHIR_STATUS[appt.status],
    start: appt.start,
    end: appt.end,
    comment: appt.notes,
    participant: [
      {
        actor: { reference: `Patient/${appt.patientId}`, display: appt.patientName },
        status: derivePatientParticipantStatus(appt.status),
      },
      {
        actor: { reference: `Practitioner/${appt.practitionerId}`, display: appt.practitionerName },
        status: 'accepted',
      },
    ],
    ...(ext.length && { extension: ext }),
  };
}

/** Finds the Patient participant entry on an Appointment — shared with the confirmation flow. */
export function findPatientParticipant(fhir: Appointment): NonNullable<Appointment['participant']>[number] | undefined {
  return fhir.participant?.find((p) => p.actor?.reference?.startsWith('Patient/'));
}

export function fromFHIRAppointment(fhir: Appointment): HHAppointment {
  const patient = findPatientParticipant(fhir);
  const practitioner = fhir.participant?.find((p) => p.actor?.reference?.startsWith('Practitioner/'));

  return {
    id: fhir.id ?? '',
    patientId: patient?.actor?.reference?.split('/')[1] ?? '',
    patientName: patient?.actor?.display ?? '',
    practitionerId: practitioner?.actor?.reference?.split('/')[1] ?? '',
    practitionerName: practitioner?.actor?.display ?? '',
    start: fhir.start ?? '',
    end: fhir.end ?? '',
    status: deriveHHStatus(fhir, patient?.status),
    notes: fhir.comment,
    isHomeVisit: getExtension(fhir as any, 'HOME_VISIT') === 'true',
    homeVisitAddress: getExtension(fhir as any, 'HOME_VISIT_ADDRESS'),
    price: getExtension(fhir as any, 'CHARGE_AMOUNT') !== undefined
      ? parseFloat(getExtension(fhir as any, 'CHARGE_AMOUNT')!)
      : undefined,
    paymentStatus: getExtension(fhir as any, 'PAYMENT_STATUS') as import('@hh/core').PaymentStatus | undefined,
  };
}
