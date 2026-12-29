import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Compact token for the reminder's Reply-To address (`confirm+<token>@domain`). The link token
 * (token.ts) is ~260 characters, far over the 64-octet local part RFC 5321 allows, and its
 * base64url is case-sensitive while some relays lowercase recipients. This one is lowercase
 * base32 of appointment id (16 bytes) + exp (4 bytes) + a 96-bit truncated HMAC: 52 characters.
 *
 * `start` and the project are signed but not carried, so the verifier reads the appointment
 * first and checks the MAC against its current `start`. A reschedule changes `start` and so
 * invalidates replies to the old reminder, like the links.
 */

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';
const MAC_BYTES = 12;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface ReplyTokenInput {
  appointmentId: string;
  projectId: string;
  start: string;
  /** Unix seconds. */
  exp: number;
}

export type ReplyTokenVerification =
  | { valid: true }
  | { valid: false; reason: 'bad-signature' | 'expired' };

function base32(bytes: Buffer): string {
  let out = '';
  let bits = 0;
  let value = 0;
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

function fromBase32(text: string): Buffer | undefined {
  const bytes: number[] = [];
  let bits = 0;
  let value = 0;
  for (const ch of text) {
    const i = ALPHABET.indexOf(ch);
    if (i < 0) return undefined;
    value = ((value << 5) | i) & 0xffff;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

function mac(input: ReplyTokenInput, secret: string): Buffer {
  // Prefixed so it can never equal a signature from token.ts, which signs base64url (no ':').
  const message = `reply:v1:${input.appointmentId}:${input.projectId}:${input.start}:${input.exp}`;
  return createHmac('sha256', secret).update(message).digest().subarray(0, MAC_BYTES);
}

export function mintReplyToken(input: ReplyTokenInput, secret: string): string {
  if (!UUID.test(input.appointmentId)) throw new Error('Reply tokens need a UUID appointment id');
  const exp = Buffer.alloc(4);
  exp.writeUInt32BE(input.exp);
  return base32(Buffer.concat([Buffer.from(input.appointmentId.replace(/-/g, ''), 'hex'), exp, mac(input, secret)]));
}

/** Reads the unsigned part, so the caller can load the appointment. Not proof of anything yet. */
export function decodeReplyToken(token: string): { appointmentId: string; exp: number } | undefined {
  const bytes = fromBase32(token.toLowerCase());
  if (!bytes || bytes.length !== 16 + 4 + MAC_BYTES) return undefined;
  const hex = bytes.subarray(0, 16).toString('hex');
  return {
    appointmentId: `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`,
    exp: bytes.readUInt32BE(16),
  };
}

export function verifyReplyToken(
  token: string,
  appointment: { projectId: string; start: string },
  secret: string,
  now: number = Math.floor(Date.now() / 1000)
): ReplyTokenVerification {
  const decoded = decodeReplyToken(token);
  if (!decoded) return { valid: false, reason: 'bad-signature' };
  const expected = mac({ ...decoded, ...appointment }, secret);
  const actual = fromBase32(token.toLowerCase())!.subarray(20);
  if (!timingSafeEqual(expected, actual)) return { valid: false, reason: 'bad-signature' };
  if (decoded.exp < now) return { valid: false, reason: 'expired' };
  return { valid: true };
}
