/** Shared by the dev-only e-mail scripts: talks to the local Mailpit (docker-compose.mail.yml). */

export const MAILPIT_URL = process.env.MAILPIT_URL ?? 'http://localhost:8025';
export const MAILPIT_SMTP_PORT = Number(process.env.MAILPIT_SMTP_PORT ?? 1025);
export const APP_URL = process.env.APP_URL ?? 'http://localhost:3000';

export interface Address {
  Address: string;
  Name: string;
}

export interface MessageSummary {
  ID: string;
  MessageID: string;
  From: Address;
  To: Address[];
  ReplyTo: Address[];
  Subject: string;
  Tags: string[];
  Created: string;
}

export interface Message extends MessageSummary {
  Text: string;
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

/** These scripts post patient replies with the webhook secret: never against a real deployment. */
export function assertLocal(...urls: string[]): void {
  for (const url of urls) {
    if (!LOCAL_HOSTS.has(new URL(url).hostname)) {
      console.error(`Refusing to run: ${url} is not localhost. These scripts are for local development only.`);
      process.exit(1);
    }
  }
}

export async function mailpit<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${MAILPIT_URL}${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', ...init?.headers },
  });
  if (!res.ok) throw new Error(`Mailpit ${path}: HTTP ${res.status}`);
  // Some endpoints (e.g. PUT /api/v1/tags) answer with plain "ok", not JSON.
  if (!res.headers.get('content-type')?.includes('application/json')) return undefined as T;
  return (await res.json()) as T;
}

export async function listMessages(limit = 100): Promise<MessageSummary[]> {
  const data = await mailpit<{ messages: MessageSummary[] }>(`/api/v1/messages?limit=${limit}`);
  return data.messages;
}

export function isConfirmAddress(address: string): boolean {
  return /^confirm\+[^@]+@/i.test(address);
}
