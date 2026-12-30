import { NextRequest, NextResponse } from 'next/server';
import { createUser, EmailTakenError } from '@/lib/users';

export async function POST(req: NextRequest) {
  const body = await req.json();
  const { name, email, password } = body;

  if (!name?.trim()) return NextResponse.json({ error: 'Nome é obrigatório' }, { status: 400 });
  if (!email?.trim()) return NextResponse.json({ error: 'E-mail é obrigatório' }, { status: 400 });
  if (!password || password.length < 8) {
    return NextResponse.json({ error: 'Senha deve ter pelo menos 8 caracteres' }, { status: 400 });
  }

  try {
    const user = await createUser({ name: name.trim(), email: email.trim().toLowerCase(), password });
    return NextResponse.json({ id: user.id }, { status: 201 });
  } catch (err) {
    if (err instanceof EmailTakenError) return NextResponse.json({ error: err.message }, { status: 409 });
    console.error('[signup] failed', err instanceof Error ? err.message : 'unknown');
    return NextResponse.json({ error: 'Erro ao criar conta' }, { status: 500 });
  }
}
