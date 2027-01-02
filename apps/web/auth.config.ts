import type { NextAuthConfig } from 'next-auth';

// Edge-safe config — no Node.js built-ins.
// Credentials provider is added only in auth.ts (server runtime).
export const authConfig: NextAuthConfig = {
  pages: { signIn: '/login', error: '/login' },
  session: { strategy: 'jwt' },
  callbacks: {
    jwt({ token, user }) {
      if (user) {
        const u = user as { practitionerId?: string; projectId?: string; membershipId?: string; practiceId?: string; role?: string; createdAt?: string; subscriptionStatus?: string; subscriptionPlan?: string };
        token.practitionerId = u.practitionerId ?? '';
        token.projectId = u.projectId ?? '';
        token.membershipId = u.membershipId ?? '';
        token.practiceId = u.practiceId ?? '';
        token.role = u.role ?? '';
        token.createdAt = u.createdAt ?? '';
        token.subscriptionStatus = u.subscriptionStatus ?? 'trial';
        token.subscriptionPlan = u.subscriptionPlan ?? 'starter';
      }
      // Sessions from before practices had a Medplum membership: sign them out.
      if (!token.membershipId || !token.practiceId) return null;
      return token;
    },
    session({ session, token }) {
      session.user.practitionerId = token.practitionerId as string;
      session.user.projectId = token.projectId as string;
      session.user.membershipId = token.membershipId as string;
      session.user.practiceId = token.practiceId as string;
      session.user.role = token.role as string;
      session.user.createdAt = token.createdAt as string ?? '';
      session.user.subscriptionStatus = token.subscriptionStatus as string ?? 'trial';
      session.user.subscriptionPlan = (token.subscriptionPlan as string) ?? 'starter';
      return session;
    },
  },
  providers: [],
};
