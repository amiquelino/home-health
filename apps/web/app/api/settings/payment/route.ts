import { NextRequest, NextResponse } from 'next/server';
import { withAuth } from '@/lib/with-auth';
import { getPaymentSettings, savePaymentSettings } from '@/lib/payment-settings';
import type { ProviderType } from '@hh/billing';

export const GET = withAuth(async (_req, session) => {
  const { type, apiKey } = await getPaymentSettings(session.user.practitionerId);
  return NextResponse.json({ type: type ?? null, configured: !!apiKey });
});

export const PUT = withAuth(async (req: NextRequest, session) => {
  const { type, apiKey } = await req.json() as { type: ProviderType; apiKey: string };

  if (!type || !apiKey?.trim()) {
    return NextResponse.json({ error: 'type e apiKey são obrigatórios' }, { status: 400 });
  }

  await savePaymentSettings(session.user.practitionerId, session.user.practiceId, { type, apiKey: apiKey.trim() });

  return NextResponse.json({ ok: true, type, configured: true });
});
