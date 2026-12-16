import 'server-only';
import { formatDate, formatTime } from '@hh/core';
import type { ConfirmationTemplateKey } from '@hh/core';

interface RenderedEmail {
  subject: string;
  text: string;
  html: string;
}

function escapeHtml(value: string): string {
  const entities: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  return value.replace(/[&<>"']/g, (c) => entities[c]);
}

export function renderReminderEmail(p: {
  patientName: string;
  practitionerName: string;
  specialty: string;
  start: string;
  confirmUrl: string;
  rescheduleUrl: string;
}): RenderedEmail {
  const when = `${formatDate(p.start)} às ${formatTime(p.start)}`;

  return {
    subject: `Lembrete da sua consulta — ${when}`,
    text: `Olá, ${p.patientName}!

Lembramos que você tem uma consulta agendada:
${when}
Com: ${p.practitionerName} — ${p.specialty}

Confirmar: ${p.confirmUrl}
Reagendar: ${p.rescheduleUrl}

Você também pode responder este e-mail com "sim" para confirmar ou "reagendar" para pedir um novo horário.

Home Health`,
    html: `<p>Olá, ${escapeHtml(p.patientName)}!</p>
<p>Lembramos que você tem uma consulta agendada:</p>
<p><strong>${escapeHtml(when)}</strong><br/>Com: ${escapeHtml(p.practitionerName)} — ${escapeHtml(p.specialty)}</p>
<p><a href="${p.confirmUrl}">Confirmar</a> &nbsp;|&nbsp; <a href="${p.rescheduleUrl}">Reagendar</a></p>
<p>Você também pode responder este e-mail com "sim" para confirmar ou "reagendar" para pedir um novo horário.</p>
<p>Home Health</p>`,
  };
}

const ACK_SUBJECT: Record<ConfirmationTemplateKey, string> = {
  confirmed: 'Consulta confirmada',
  'reschedule-ack': 'Pedido de reagendamento recebido',
  'flagged-ack': 'Recebemos sua mensagem',
  'handoff-ack': 'Recebemos sua mensagem',
  'unknown-ack': 'Não entendemos sua resposta',
  'already-done': 'Esta consulta já foi atualizada',
};

const ACK_BODY: Record<ConfirmationTemplateKey, string> = {
  confirmed: 'Consulta confirmada! Até breve.',
  'reschedule-ack':
    'Recebemos seu pedido de reagendamento. A clínica vai entrar em contato para combinar um novo horário.',
  'flagged-ack': 'Recebemos sua mensagem e um responsável da clínica vai entrar em contato.',
  'handoff-ack': 'Recebemos sua mensagem — nossa equipe vai te responder em breve.',
  'unknown-ack':
    'Não conseguimos entender sua resposta. Responda apenas "sim" para confirmar ou "reagendar" para remarcar, ou entre em contato com a clínica.',
  'already-done': 'Esta consulta já tinha um status diferente de pendente — nenhuma mudança foi feita.',
};

export function renderAckEmail(templateKey: ConfirmationTemplateKey): RenderedEmail {
  const text = ACK_BODY[templateKey];
  return { subject: ACK_SUBJECT[templateKey], text, html: `<p>${escapeHtml(text)}</p>` };
}
