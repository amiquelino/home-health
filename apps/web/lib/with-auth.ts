import 'server-only';
import { NextRequest, NextResponse } from 'next/server';
import { redirect } from 'next/navigation';
import { auth } from '@/auth';
import type { Session } from 'next-auth';
import { asMember } from './medplum-client';
import { isMembershipActive } from './users';

type AuthedHandler = (
  req: NextRequest,
  session: Session,
  context?: { params: Promise<Record<string, string>> }
) => Promise<NextResponse>;

/**
 * For server pages: reads Medplum as the signed-in user, like `withAuth` does for API routes.
 * Sends the visitor to the login page when there is no usable session.
 */
export async function asSignedInUser<T>(fn: (session: Session) => Promise<T>): Promise<T> {
  const session = await auth();
  if (!session?.user.membershipId || !(await isMembershipActive(session.user.membershipId))) redirect('/login');
  return asMember(session.user.membershipId, () => fn(session));
}

/**
 * Wraps an API route handler with session verification.
 * Returns 401 if no valid session exists. Medplum requests made by the handler act on behalf of
 * the user's membership (see `asMember`).
 * Passes the typed session to the handler — no need to call auth() inside.
 */
export function withAuth(handler: AuthedHandler) {
  return async (
    req: NextRequest,
    context?: { params: Promise<Record<string, string>> }
  ): Promise<NextResponse> => {
    const session = await auth();
    if (!session?.user.membershipId || !(await isMembershipActive(session.user.membershipId))) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    // Every Medplum request in the handler acts for the user: their practice policy applies.
    return asMember(session.user.membershipId, () => handler(req, session, context));
  };
}
