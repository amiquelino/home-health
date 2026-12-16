/** `Task.code` for staff follow-ups raised by the confirmation flow. */
export const CONFIRMATION_TASK_SYSTEM = 'https://homehealth.com.br/fhir/CodeSystem/confirmation-task';

export type ConfirmationTaskCode = 'reschedule' | 'review' | 'handoff';

export const CONFIRMATION_TASK_LABELS: Record<ConfirmationTaskCode, string> = {
  reschedule: 'Pedido de reagendamento',
  review: 'Revisar resposta do paciente',
  handoff: 'Responder paciente',
};
