/**
 * Best-effort heuristics for e-mail replies, which (unlike a WhatsApp message) usually carry
 * quoted history, a signature, or come from an auto-responder. Neither is exact — false negatives
 * just fall through to 'unknown', which is safe; the risk is a false positive on auto-reply
 * detection, which is why the checks below are conservative.
 */

const QUOTE_CUT_PATTERNS: RegExp[] = [
  /^on .+wrote:$/i, // Gmail/Apple Mail (EN)
  /^em .+escreveu:$/i, // Gmail (PT-BR)
  /^-{2,}\s*original message\s*-{2,}$/i, // Outlook (EN)
  /^-{2,}\s*mensagem original\s*-{2,}$/i, // Outlook (PT-BR)
  /^de:\s*.+$/i, // Outlook reply header (PT-BR) "De: ..."
  /^from:\s*.+$/i, // Outlook reply header (EN)
  /^>/, // quoted line
  /^--\s*$/, // RFC 3676 signature delimiter
];

/** Cuts a reply body at the first quoted-history/signature marker. */
export function stripQuotedReply(raw: string): string {
  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  const kept: string[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (QUOTE_CUT_PATTERNS.some((pattern) => pattern.test(trimmed))) break;
    kept.push(line);
  }
  return kept.join('\n').trim();
}

/**
 * Detects an auto-responder (out-of-office, mailing-list bounce, etc.) from its headers, so it
 * never gets treated as a patient reply. Header names/values are matched case-insensitively.
 */
export function isAutoReply(headers: Record<string, string | undefined>): boolean {
  const normalized: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (value !== undefined) normalized[key.toLowerCase()] = value.toLowerCase();
  }

  if (normalized['auto-submitted'] && normalized['auto-submitted'] !== 'no') return true;
  if (normalized['x-autoreply'] !== undefined) return true;
  if (normalized['x-autorespond'] !== undefined) return true;

  const precedence = normalized['precedence'];
  if (precedence === 'bulk' || precedence === 'junk' || precedence === 'list') return true;

  return false;
}
