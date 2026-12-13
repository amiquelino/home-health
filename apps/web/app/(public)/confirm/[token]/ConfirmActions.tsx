'use client';

import { useState } from 'react';

type Action = 'confirm' | 'reschedule';

const ACK_MESSAGE: Record<string, string> = {
  confirmed: 'Consulta confirmada! Até breve.',
  'reschedule-ack': 'Pedido de reagendamento recebido. A clínica vai entrar em contato.',
  'already-done': 'Esta consulta já estava confirmada ou não está mais pendente.',
};

export function ConfirmActions({ token, defaultAction }: { token: string; defaultAction: Action }) {
  const [loading, setLoading] = useState<Action | null>(null);
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);

  async function act(action: Action) {
    setLoading(action);
    try {
      const res = await fetch(`/api/public/confirm/${token}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      const data = await res.json();
      if (!res.ok) {
        setResult({ ok: false, message: data.error ?? 'Não foi possível processar.' });
        return;
      }
      setResult({ ok: true, message: ACK_MESSAGE[data.templateKey as string] ?? 'Feito!' });
    } catch {
      setResult({ ok: false, message: 'Erro de conexão. Tente de novo em alguns instantes.' });
    } finally {
      setLoading(null);
    }
  }

  if (result) {
    return (
      <div
        className={`mt-6 rounded-lg border px-3 py-2 text-sm ${
          result.ok ? 'bg-green-50 border-green-200 text-green-700' : 'bg-red-50 border-red-200 text-red-700'
        }`}
      >
        {result.message}
      </div>
    );
  }

  return (
    <div className="mt-6 flex gap-3">
      <button
        type="button"
        onClick={() => act('confirm')}
        disabled={loading !== null}
        className={`flex-1 text-white text-sm font-medium py-2.5 rounded-lg transition-colors disabled:opacity-60 ${
          defaultAction === 'confirm' ? 'bg-sky-600 hover:bg-sky-700' : 'bg-slate-500 hover:bg-slate-600'
        }`}
      >
        {loading === 'confirm' ? 'Confirmando...' : 'Confirmar'}
      </button>
      <button
        type="button"
        onClick={() => act('reschedule')}
        disabled={loading !== null}
        className="flex-1 border border-slate-300 text-slate-700 text-sm font-medium py-2.5 rounded-lg hover:bg-slate-50 transition-colors disabled:opacity-60"
      >
        {loading === 'reschedule' ? 'Enviando...' : 'Reagendar'}
      </button>
    </div>
  );
}
