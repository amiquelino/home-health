/**
 * Dev only: forwards patient replies that land in Mailpit to the app's inbound e-mail webhook,
 * the way a real provider's inbound route would. Polls instead of using Mailpit's webhook, so
 * Mailpit (in Docker) never has to reach the host, and nothing is dropped by its rate limit.
 *
 *   npm run email:bridge --workspace=@hh/web
 *
 * Only messages addressed to `confirm+<token>@…` are forwarded; each is tagged `forwarded` in
 * Mailpit so it's sent once. Needs WEBHOOK_SECRET (read from .env.local).
 */
import { APP_URL, MAILPIT_URL, assertLocal, isConfirmAddress, listMessages, mailpit, type Message } from './mailpit';

const TAG = 'forwarded';
const INTERVAL_MS = 2000;

assertLocal(APP_URL, MAILPIT_URL);
const secret = process.env.WEBHOOK_SECRET;
if (!secret) {
  console.error('WEBHOOK_SECRET is not set (apps/web/.env.local).');
  process.exit(1);
}

async function forward(id: string): Promise<void> {
  const message = await mailpit<Message>(`/api/v1/message/${id}`);
  const rawHeaders = await mailpit<Record<string, string[]>>(`/api/v1/message/${id}/headers`);
  const headers = Object.fromEntries(Object.entries(rawHeaders).map(([k, v]) => [k, v[0] ?? '']));
  const to = message.To.map((a) => a.Address).find(isConfirmAddress) ?? '';

  const res = await fetch(`${APP_URL}/api/webhooks/email`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-webhook-secret': secret as string },
    body: JSON.stringify({ to, from: message.From.Address, text: message.Text, headers }),
  });
  if (!res.ok) throw new Error(`webhook: HTTP ${res.status}`);

  await mailpit('/api/v1/tags', {
    method: 'PUT',
    body: JSON.stringify({ IDs: [id], Tags: [...message.Tags, TAG] }),
  });
  console.log(`[bridge] forwarded ${id} → ${res.status}`);
}

async function tick(): Promise<void> {
  const pending = (await listMessages()).filter(
    (m) => !m.Tags.includes(TAG) && m.To.some((a) => isConfirmAddress(a.Address))
  );
  // Oldest first, as a provider would deliver them.
  for (const m of pending.reverse()) {
    try {
      await forward(m.ID);
    } catch (err) {
      console.error(`[bridge] ${m.ID}: ${(err as Error).message}; retrying next tick`);
    }
  }
}

console.log(`[bridge] ${MAILPIT_URL} → ${APP_URL}/api/webhooks/email (every ${INTERVAL_MS / 1000}s)`);
async function loop(): Promise<never> {
  for (;;) {
    await tick().catch((err: Error) => console.error(`[bridge] ${err.message}`));
    await new Promise((r) => setTimeout(r, INTERVAL_MS));
  }
}
void loop();
