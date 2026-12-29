/**
 * Dev only: replies, as the patient, to the latest reminder in Mailpit, the way a mail client
 * would (to its Reply-To, with In-Reply-To and the original quoted below).
 *
 *   npm run email:reply --workspace=@hh/web -- "pode confirmar"
 *   npm run email:reply --workspace=@hh/web -- "pode confirmar" --to paciente@exemplo.com.br
 *   npm run email:reply --workspace=@hh/web -- "pode confirmar" --message-id <id>   (redelivery)
 *
 * The reply lands in Mailpit; `npm run email:bridge` forwards it to the app.
 */
import { createTransport } from 'nodemailer';
import { randomUUID } from 'node:crypto';
import { MAILPIT_SMTP_PORT, MAILPIT_URL, assertLocal, isConfirmAddress, listMessages, mailpit, type Message } from './mailpit';

function parseArgs(argv: string[]): { text: string; to?: string; messageId?: string } {
  const out: { text: string; to?: string; messageId?: string } = { text: '' };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--to') out.to = argv[++i];
    else if (argv[i] === '--message-id') out.messageId = argv[++i];
    else out.text = argv[i];
  }
  return out;
}

async function main(): Promise<void> {
  assertLocal(MAILPIT_URL);
  const args = parseArgs(process.argv.slice(2));
  if (!args.text) {
    console.error('Usage: email:reply -- "<reply text>" [--to <patient e-mail>] [--message-id <id>]');
    process.exit(1);
  }

  // Newest first; the first one with a confirm+ Reply-To is the latest reminder (or ack).
  const original = (await listMessages()).find(
    (m) =>
      m.ReplyTo.some((a) => isConfirmAddress(a.Address)) &&
      !m.To.some((a) => isConfirmAddress(a.Address)) &&
      (!args.to || m.To.some((a) => a.Address.toLowerCase() === args.to?.toLowerCase()))
  );
  if (!original) {
    console.error('No reminder found in Mailpit. Send one from the appointment modal first.');
    process.exit(1);
  }
  const full = await mailpit<Message>(`/api/v1/message/${original.ID}`);
  const replyTo = original.ReplyTo.map((a) => a.Address).find(isConfirmAddress) as string;
  const inReplyTo = `<${original.MessageID}>`;
  const quoted = full.Text.split('\n').map((l) => `> ${l}`).join('\n');

  const messageId = args.messageId ?? `<${randomUUID()}@paciente.localhost>`;
  const transport = createTransport({ host: new URL(MAILPIT_URL).hostname, port: MAILPIT_SMTP_PORT, secure: false });
  await transport.sendMail({
    from: original.To[0]?.Address,
    to: replyTo,
    subject: original.Subject.startsWith('Re:') ? original.Subject : `Re: ${original.Subject}`,
    text: `${args.text}\n\nEm ${new Date(original.Created).toLocaleString('pt-BR')}, ${original.From.Address} escreveu:\n${quoted}\n`,
    inReplyTo,
    references: inReplyTo,
    messageId,
  });
  console.log(`Reply sent (Message-ID ${messageId}); pass it to --message-id to redeliver it.`);
}

main().catch((err: Error) => {
  console.error(err.message);
  process.exit(1);
});
