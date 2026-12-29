import 'server-only';
import { createTransport, type Transporter } from 'nodemailer';

export interface OutgoingEmail {
  to: string;
  subject: string;
  text: string;
  html: string;
  /**
   * Per-appointment reply-to address, e.g. `confirm+<token>@...`. Inbound replies are matched
   * to an appointment by this address — never by the sender's `From` header, which isn't
   * trustworthy identity.
   */
  replyTo: string;
}

export interface EmailProvider {
  send(email: OutgoingEmail): Promise<void>;
}

/**
 * Logs instead of sending: the default when EMAIL_PROVIDER isn't set. Never logs `to`/`subject`/
 * body, only that a send was attempted, consistent with the no-message-content logging rule.
 */
export class NoopEmailProvider implements EmailProvider {
  async send(_email: OutgoingEmail): Promise<void> {
    console.log('[email] send (noop provider — no EmailProvider configured yet)');
  }
}

/**
 * Any SMTP server: Mailpit locally (docker-compose.mail.yml), or a real provider's SMTP relay.
 * Logs only that a send succeeded or failed, never the addresses or content.
 */
export class SmtpEmailProvider implements EmailProvider {
  private readonly transport: Transporter;

  constructor(
    options: { host: string; port: number; user?: string; pass?: string },
    private readonly from: string
  ) {
    this.transport = createTransport({
      host: options.host,
      port: options.port,
      secure: options.port === 465,
      auth: options.user ? { user: options.user, pass: options.pass ?? '' } : undefined,
    });
  }

  async send(email: OutgoingEmail): Promise<void> {
    try {
      await this.transport.sendMail({
        from: this.from,
        to: email.to,
        replyTo: email.replyTo,
        subject: email.subject,
        text: email.text,
        html: email.html,
      });
      console.log('[email] sent (smtp)');
    } catch (err) {
      console.error('[email] smtp send failed:', (err as { code?: string }).code ?? 'unknown');
      throw err;
    }
  }
}

function createProvider(): EmailProvider {
  if (process.env.EMAIL_PROVIDER !== 'smtp') return new NoopEmailProvider();
  const host = process.env.SMTP_HOST;
  if (!host) throw new Error('EMAIL_PROVIDER=smtp needs SMTP_HOST');
  return new SmtpEmailProvider(
    {
      host,
      port: Number(process.env.SMTP_PORT ?? 587),
      user: process.env.SMTP_USER || undefined,
      pass: process.env.SMTP_PASS || undefined,
    },
    process.env.EMAIL_FROM ?? 'Home Health <nao-responda@localhost>'
  );
}

let provider: EmailProvider | undefined;

export function getEmailProvider(): EmailProvider {
  if (!provider) provider = createProvider();
  return provider;
}
