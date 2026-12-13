import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Signed, no-login confirmation link token. Pure — the secret is passed in by the caller
 * (apps/web reads it from env); this module never touches process.env so it stays testable
 * without any environment setup.
 *
 * Bound to `start`, not `meta.versionId`: the confirm action itself changes versionId, so
 * binding to it would make a second click on the SAME link say "invalid" instead of
 * "already confirmed". Binding to `start` means a reschedule (which changes `start`)
 * naturally invalidates old links, per the scheduling guide's "invalidate obsolete reminders"
 * rule — without needing a revocation table.
 */
export interface ConfirmationTokenPayload {
  appointmentId: string;
  projectId: string;
  start: string;
  /** Unix seconds. */
  exp: number;
}

export type TokenVerificationResult =
  | { valid: true; payload: ConfirmationTokenPayload }
  | { valid: false; reason: 'malformed' | 'bad-signature' | 'expired' };

function sign(body: string, secret: string): string {
  return createHmac('sha256', secret).update(body).digest('base64url');
}

export function mintConfirmationToken(payload: ConfirmationTokenPayload, secret: string): string {
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  return `${body}.${sign(body, secret)}`;
}

export function verifyConfirmationToken(
  token: string,
  secret: string,
  now: number = Math.floor(Date.now() / 1000)
): TokenVerificationResult {
  const parts = token.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return { valid: false, reason: 'malformed' };
  }
  const [body, signature] = parts;

  const expectedBuf = Buffer.from(sign(body, secret));
  const actualBuf = Buffer.from(signature);
  if (expectedBuf.length !== actualBuf.length || !timingSafeEqual(expectedBuf, actualBuf)) {
    return { valid: false, reason: 'bad-signature' };
  }

  let payload: ConfirmationTokenPayload;
  try {
    payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch {
    return { valid: false, reason: 'malformed' };
  }
  if (
    typeof payload?.appointmentId !== 'string' ||
    typeof payload?.projectId !== 'string' ||
    typeof payload?.start !== 'string' ||
    typeof payload?.exp !== 'number'
  ) {
    return { valid: false, reason: 'malformed' };
  }
  if (payload.exp < now) {
    return { valid: false, reason: 'expired' };
  }

  return { valid: true, payload };
}
