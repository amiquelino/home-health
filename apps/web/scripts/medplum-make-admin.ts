/**
 * Dev only, run once per local Medplum: makes the app's ClientApplication a project admin. The
 * app needs it to invite users, set `meta.accounts` and act on behalf of a membership.
 *
 *   MEDPLUM_SUPERADMIN_EMAIL=… MEDPLUM_SUPERADMIN_PASSWORD=… npm run medplum:make-admin --workspace=@hh/web
 *
 * Signs in as the local server's super admin (`defaultSuperAdminEmail` in
 * infrastructure/docker/medplum.config.json; the seed password unless you changed it). In
 * production a super admin sets the flag once, by hand: never ship super-admin credentials.
 */
import { createHash, randomBytes } from 'node:crypto';
import { assertLocalMedplum, BASE, client, PROJECT_ID, serviceToken } from './medplum-dev';

async function main(): Promise<void> {
  assertLocalMedplum();
  const email = process.env.MEDPLUM_SUPERADMIN_EMAIL;
  const password = process.env.MEDPLUM_SUPERADMIN_PASSWORD;
  if (!email || !password) {
    console.error('Set MEDPLUM_SUPERADMIN_EMAIL and MEDPLUM_SUPERADMIN_PASSWORD.');
    process.exit(1);
  }

  const verifier = randomBytes(32).toString('base64url');
  const login = await (
    await fetch(`${BASE}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        email,
        password,
        scope: 'openid',
        codeChallenge: createHash('sha256').update(verifier).digest('base64url'),
        codeChallengeMethod: 'S256',
      }),
    })
  ).json();
  let code: string | undefined = login.code;
  if (!code && login.memberships) {
    const m = (login.memberships as { id: string; project?: { reference?: string } }[]).find((x) => x.project?.reference === `Project/${PROJECT_ID}`) ?? login.memberships[0];
    code = (
      await (
        await fetch(`${BASE}/auth/profile`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ login: login.login, profile: m.id }),
        })
      ).json()
    ).code;
  }
  if (!code) {
    console.error('Super-admin sign-in failed.');
    process.exit(1);
  }
  const tokenRes = await fetch(`${BASE}/oauth2/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code, code_verifier: verifier }),
  });
  const adminToken = ((await tokenRes.json()) as { access_token?: string }).access_token;
  if (!adminToken) {
    console.error('Super-admin token exchange failed.');
    process.exit(1);
  }

  // The app's own membership, as the app sees it.
  const me = await (await fetch(`${BASE}/auth/me`, { headers: { Authorization: `Bearer ${await serviceToken()}` } })).json();
  const membershipId: string = me.membership.id;

  const call = client(adminToken);
  const membership = await call<{ admin?: boolean }>('GET', `/fhir/R4/ProjectMembership/${membershipId}`);
  if (membership.admin) {
    console.log('The app client is already a project admin.');
  } else {
    await call('PUT', `/fhir/R4/ProjectMembership/${membershipId}`, { ...membership, admin: true });
    console.log('The app client is now a project admin.');
  }
  await fetch(`${BASE}/oauth2/logout`, { method: 'POST', headers: { Authorization: `Bearer ${adminToken}` } });
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
