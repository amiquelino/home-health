import { after, NextRequest, NextResponse } from 'next/server';
import { isAutoReply, stripQuotedReply } from '@hh/core';
import {
  applyReplyText,
  getReplyHistory,
  hashMessageId,
  peekTokenAppointment,
  recordReplyReceived,
} from '@/lib/confirmation';
import { renderAckEmail } from '@/lib/emailTemplates';
import { getEmailProvider } from '@/lib/email';
import { safeCompare } from '@/lib/safe-compare';

/**
 * Inbound e-mail webhook. The payload shape below (`to`/`text`/`headers`/`from`) is a
 * provider-agnostic placeholder — the real field names depend on the e-mail provider chosen
 * (Postmark/Mailgun/SES/...), which is still an open decision (see
 * apps/web/docs/decisions/scheduling.md). Adapt the parsing in this one function once that's
 * picked; everything downstream (token, intent, mutation, audit) is already provider-agnostic.
 */
interface InboundEmailPayload {
  to: string;
  from: string;
  text: string;
  headers: Record<string, string>;
}

function parsePayload(body: unknown): InboundEmailPayload {
  const b = (body ?? {}) as Partial<InboundEmailPayload>;
  return {
    to: b.to ?? '',
    from: b.from ?? '',
    text: b.text ?? '',
    headers: b.headers ?? {},
  };
}

/** Recipient looks like `confirm+<token>@domain`. */
function extractToken(to: string): string | undefined {
  const match = /^confirm\+([^@]+)@/i.exec(to.trim());
  return match?.[1];
}

function getHeader(headers: Record<string, string>, name: string): string | undefined {
  const key = Object.keys(headers).find((k) => k.toLowerCase() === name);
  return key ? headers[key] : undefined;
}

export async function POST(req: NextRequest) {
  const secret = req.headers.get('x-webhook-secret');
  if (!safeCompare(secret, process.env.WEBHOOK_SECRET)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const payload = parsePayload(await req.json().catch(() => ({})));

  // Never treat an auto-responder (out-of-office, mailing-list bounce, ...) as a patient reply —
  // otherwise two auto-responders can loop into each other.
  if (isAutoReply(payload.headers)) {
    return NextResponse.json({ ok: true });
  }

  const token = extractToken(payload.to);
  const resolved = token ? peekTokenAppointment(token) : undefined;
  if (!token || !resolved) {
    return NextResponse.json({ ok: true });
  }
  const { appointmentId, projectId } = resolved;

  // The model isn't deterministic, so a provider redelivering the same e-mail could otherwise
  // turn into a second, different action.
  const messageId = getHeader(payload.headers, 'message-id');
  const messageIdHash = messageId ? hashMessageId(messageId) : undefined;
  const history = await getReplyHistory(appointmentId, projectId);
  if (messageIdHash && history.messageIdHashes.has(messageIdHash)) {
    return NextResponse.json({ ok: true });
  }
  await recordReplyReceived(appointmentId, projectId, messageIdHash);

  const body = stripQuotedReply(payload.text);

  // CPU inference can outlast how long e-mail providers wait before redelivering, so answer first.
  after(async () => {
    const result = await applyReplyText(token, body);
    if (!result.ok) return;

    // Cap the automatic "we didn't understand" reply to one per appointment — best-effort (a race
    // could still send two), which is fine: it's a UX nicety, not a safety requirement.
    if (result.decision.action === 'unknown' && history.hadUnknownReply) return;

    if (payload.from) {
      const ack = renderAckEmail(result.decision.templateKey);
      await getEmailProvider().send({
        to: payload.from,
        subject: ack.subject,
        text: ack.text,
        html: ack.html,
        replyTo: payload.to,
      });
    }
  });

  return NextResponse.json({ ok: true });
}
