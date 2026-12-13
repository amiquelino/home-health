import { timingSafeEqual } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { isAutoReply, parseInboundIntent, stripQuotedReply } from '@hh/core';
import { AUDIT_SUBTYPE_SYSTEM } from '@hh/fhir';
import type { AuditEvent } from '@medplum/fhirtypes';
import { fhirSearch } from '@/lib/medplum-client';
import { applyConfirmationAction, peekTokenAppointment } from '@/lib/confirmation';
import { renderAckEmail } from '@/lib/emailTemplates';
import { getEmailProvider } from '@/lib/email';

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

function timingSafeSecretEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  return bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
}

/** Recipient looks like `confirm+<token>@domain`. */
function extractToken(to: string): string | undefined {
  const match = /^confirm\+([^@]+)@/i.exec(to.trim());
  return match?.[1];
}

async function hasPriorUnknownReply(appointmentId: string, projectId: string): Promise<boolean> {
  const events = await fhirSearch<AuditEvent>(
    'AuditEvent',
    { entity: `Appointment/${appointmentId}` },
    projectId
  );
  return events.some((e) => e.subtype?.some((s) => s.system === AUDIT_SUBTYPE_SYSTEM && s.code === 'intent-unknown'));
}

export async function POST(req: NextRequest) {
  const secret = req.headers.get('x-webhook-secret') ?? '';
  const expected = process.env.WEBHOOK_SECRET ?? '';
  if (!expected || !timingSafeSecretEqual(secret, expected)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const payload = parsePayload(await req.json().catch(() => ({})));

  // Never treat an auto-responder (out-of-office, mailing-list bounce, ...) as a patient reply —
  // otherwise two auto-responders can loop into each other.
  if (isAutoReply(payload.headers)) {
    return NextResponse.json({ ok: true });
  }

  const token = extractToken(payload.to);
  if (!token) {
    return NextResponse.json({ ok: true });
  }

  const resolved = peekTokenAppointment(token);
  const body = stripQuotedReply(payload.text);
  const intent = parseInboundIntent(body);

  const alreadyRepliedUnknown =
    intent === 'unknown' && resolved ? await hasPriorUnknownReply(resolved.appointmentId, resolved.projectId) : false;

  const result = await applyConfirmationAction(token, intent);
  if (!result.ok) {
    return NextResponse.json({ ok: true });
  }

  // Cap the automatic "we didn't understand" reply to one per appointment — best-effort (a race
  // could still send two), which is fine here: it's a UX nicety, not a safety/idempotency
  // requirement like the confirm/cancel state machine itself.
  if (intent === 'unknown' && alreadyRepliedUnknown) {
    return NextResponse.json({ ok: true });
  }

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

  return NextResponse.json({ ok: true });
}
