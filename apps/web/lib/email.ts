import 'server-only';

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
 * Logs instead of sending. The real provider (Postmark/Mailgun/SES/...) is still an open
 * decision — see apps/web/docs/decisions/scheduling.md — so this keeps the rest of the flow
 * (token, FHIR writes, AuditEvent) fully working without it. Never logs `to`/`subject`/body —
 * only that a send was attempted, consistent with the no-message-content logging rule.
 */
export class NoopEmailProvider implements EmailProvider {
  async send(_email: OutgoingEmail): Promise<void> {
    console.log('[email] send (noop provider — no EmailProvider configured yet)');
  }
}

let provider: EmailProvider | undefined;

export function getEmailProvider(): EmailProvider {
  if (!provider) provider = new NoopEmailProvider();
  return provider;
}
