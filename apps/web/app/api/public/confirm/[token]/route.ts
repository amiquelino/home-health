import { NextRequest, NextResponse } from 'next/server';
import { applyConfirmationAction, getConfirmationSummary } from '@/lib/confirmation';

type RouteContext = { params: Promise<{ token: string }> };

const REASON_STATUS: Record<string, number> = {
  invalid: 400,
  expired: 410,
  rescheduled: 410,
  'not-found': 404,
};

const REASON_MESSAGE: Record<string, string> = {
  invalid: 'Link inválido.',
  expired: 'Este link expirou.',
  rescheduled: 'Esta consulta foi reagendada — peça um novo lembrete.',
  'not-found': 'Consulta não encontrada.',
};

/**
 * Read-only. Never mutates — link-prefetch scanners (Outlook Safe Links and similar) hit every
 * link in an e-mail automatically, so if GET confirmed the appointment, a scanner would confirm
 * it before the patient ever saw the page. The mutation only happens on POST, from the button
 * click on the page this feeds.
 */
export async function GET(_req: NextRequest, { params }: RouteContext) {
  const { token } = await params;
  const result = await getConfirmationSummary(token);

  if (!result.ok) {
    return NextResponse.json({ error: REASON_MESSAGE[result.reason] }, { status: REASON_STATUS[result.reason] });
  }
  return NextResponse.json(result.summary);
}

export async function POST(req: NextRequest, { params }: RouteContext) {
  const { token } = await params;
  const body = await req.json().catch(() => ({}));

  if (body.action !== 'confirm' && body.action !== 'reschedule') {
    return NextResponse.json({ error: 'Ação inválida.' }, { status: 400 });
  }

  const result = await applyConfirmationAction(token, body.action);
  if (!result.ok) {
    return NextResponse.json({ error: REASON_MESSAGE[result.reason] }, { status: REASON_STATUS[result.reason] });
  }
  return NextResponse.json({ action: result.decision.action, templateKey: result.decision.templateKey });
}
