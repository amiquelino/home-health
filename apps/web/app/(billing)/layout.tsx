import { redirect } from 'next/navigation';
import { auth, signOut } from '@/auth';

async function logoutAction() {
  'use server';
  await signOut({ redirectTo: '/login' });
}

/**
 * Session only, no subscription check: `(app)/layout.tsx` sends expired and blocked users here,
 * so this page must not run that check itself or it redirects to itself forever.
 */
export default async function BillingLayout({ children }: { children: React.ReactNode }) {
  const session = await auth();
  if (!session) redirect('/login');

  return (
    <div className="min-h-screen bg-slate-50">
      <header className="flex items-center justify-between px-6 py-3 bg-white border-b border-slate-200">
        <span className="text-sm font-bold text-slate-900">Home Health</span>
        <form action={logoutAction}>
          <button type="submit" className="text-xs text-slate-500 hover:text-slate-800 transition-colors">
            Sair
          </button>
        </form>
      </header>
      <main className="px-4 py-8">{children}</main>
    </div>
  );
}
