'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { formatDateTime } from '@hh/core';
import type { PendingTask } from '@/app/api/tasks/route';

function timeAgo(iso?: string): string {
  if (!iso) return '';
  const minutes = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  if (minutes < 60) return `há ${Math.max(minutes, 1)} min`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `há ${hours} h`;
  return `há ${Math.round(hours / 24)} d`;
}

const REASON_STYLE: Record<PendingTask['reason'], string> = {
  handoff: 'bg-amber-100 text-amber-800',
  reschedule: 'bg-sky-100 text-sky-800',
  review: 'bg-slate-100 text-slate-700',
};

export function TasksPageClient() {
  const [tasks, setTasks] = useState<PendingTask[]>([]);
  const [loading, setLoading] = useState(true);
  const [resolving, setResolving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/tasks');
      const data = await res.json();
      setTasks(Array.isArray(data) ? data : []);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  async function resolve(task: PendingTask) {
    setResolving(task.id);
    setError(null);
    try {
      const res = await fetch(`/api/tasks/${task.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ versionId: task.versionId }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError(data.error ?? 'Erro ao resolver pendência');
      }
      await load();
    } finally {
      setResolving(null);
    }
  }

  return (
    <div className="flex-1 min-h-0 overflow-y-auto p-6">
      <div className="mb-6">
        <h1 className="text-xl font-bold text-slate-900">Pendências</h1>
        <p className="text-sm text-slate-500">Respostas de pacientes que precisam de alguém da equipe.</p>
      </div>

      {error && <p className="text-sm text-red-600 bg-red-50 rounded-lg px-3 py-2 mb-4">{error}</p>}

      {loading ? (
        <p className="text-sm text-slate-400">Carregando…</p>
      ) : tasks.length === 0 ? (
        <p className="text-sm text-slate-400">Nenhuma pendência no momento.</p>
      ) : (
        <ul className="space-y-3">
          {tasks.map((task) => (
            <li
              key={task.id}
              className="bg-white rounded-xl border border-slate-200 p-4 flex items-center justify-between gap-4"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2 mb-1">
                  <span className={`text-xs font-medium px-2 py-0.5 rounded ${REASON_STYLE[task.reason]}`}>
                    {task.reasonLabel}
                  </span>
                  <span className="text-xs text-slate-400">{timeAgo(task.authoredOn)}</span>
                </div>
                <p className="text-sm font-medium text-slate-900 truncate">{task.patientName || 'Paciente'}</p>
                {task.start && (
                  <p className="text-xs text-slate-500">Consulta: {formatDateTime(task.start)}</p>
                )}
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {task.patientId && (
                  <Link
                    href={`/patients/${task.patientId}`}
                    className="text-sm text-sky-700 hover:text-sky-900 px-3 py-2"
                  >
                    Ver paciente
                  </Link>
                )}
                <button
                  onClick={() => resolve(task)}
                  disabled={resolving === task.id}
                  className="bg-sky-600 hover:bg-sky-700 disabled:opacity-50 text-white text-sm font-medium px-4 py-2 rounded-lg transition-colors"
                >
                  {resolving === task.id ? 'Salvando…' : 'Resolvido'}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
