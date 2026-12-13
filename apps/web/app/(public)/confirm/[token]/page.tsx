import { formatDate, formatTime } from '@hh/core';
import { getConfirmationSummary } from '@/lib/confirmation';
import { ConfirmActions } from './ConfirmActions';

const ERROR_MESSAGE: Record<string, string> = {
  invalid: 'Link inválido.',
  expired: 'Este link expirou.',
  rescheduled: 'Esta consulta foi reagendada — peça um novo lembrete à clínica.',
  'not-found': 'Consulta não encontrada.',
};

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen flex items-center justify-center bg-slate-50 px-4">
      <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-8 w-full max-w-sm">
        <h1 className="text-lg font-semibold text-slate-900 mb-4">Home Health</h1>
        {children}
      </div>
    </div>
  );
}

export default async function ConfirmPage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ action?: string }>;
}) {
  const { token } = await params;
  const { action } = await searchParams;

  const result = await getConfirmationSummary(token);

  if (!result.ok) {
    return (
      <Shell>
        <p className="text-sm text-red-600">{ERROR_MESSAGE[result.reason]}</p>
      </Shell>
    );
  }

  const { summary } = result;

  if (!summary.pending) {
    return (
      <Shell>
        <p className="text-sm text-slate-600">Esta consulta já foi atualizada — não é mais necessário confirmar.</p>
      </Shell>
    );
  }

  return (
    <Shell>
      <p className="text-sm text-slate-500">Consulta com {summary.practitionerName}</p>
      <p className="text-lg font-semibold text-slate-900">
        {formatDate(summary.start)} às {formatTime(summary.start)}
      </p>
      {summary.alreadyConfirmed && (
        <p className="mt-3 text-sm text-green-700">Você já confirmou esta consulta.</p>
      )}
      <ConfirmActions token={token} defaultAction={action === 'reschedule' ? 'reschedule' : 'confirm'} />
    </Shell>
  );
}
