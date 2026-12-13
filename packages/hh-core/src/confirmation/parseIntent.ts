import type { ConfirmationIntent } from './types';

/**
 * Deterministic, regex-based intent parsing — no AI. Shared by every channel
 * (WhatsApp free text, e-mail reply body after stripQuotedReply).
 */
export function parseInboundIntent(text: string): ConfirmationIntent {
  const t = text
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, ''); // strip diacritics (á→a, ã→a, ...)

  if (/^(sim|s|confirmo|ok)$/.test(t)) return 'confirm';
  if (/^(reagendar|remarcar|outro dia|outra hora)/.test(t)) return 'reschedule';
  if (/^(cancelar|nao|n)$/.test(t)) return 'cancel';
  return 'unknown';
}
