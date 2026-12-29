# Upstream Medplum sync — runbook

How to merge `upstream/main` (medplum/medplum, the `upstream` remote) into this fork, and the
checklist of things that have actually gone wrong in past syncs.

## Steps

1. Branch from `main` as `upstream-sync/YYYY-MM-DD` and merge `upstream/main`.
2. Resolve conflicts:
   - `.github/workflows/*`: this fork runs only its own `pr-checks.yml`. Delete every other
     workflow upstream brings in, whether it shows up as a conflict (modified upstream, deleted
     here) or as a new file. Past examples: the `vouch-*.yml` and `renovate.yml` workflows,
     plus the config files only they read (`.github/VOUCHED.td`,
     `.github/pr-unvouched-message`, `.github/renovate.json`), removed in #40.
   - `package-lock.json`: regenerate it from scratch with `npm install` instead of hand-merging.
3. **Build `apps/web` locally before opening the PR:**

   ```bash
   npm install
   npm run build --workspace=@hh/web
   ```

   Don't wait for CI to be the first place a missing module shows up.
4. Run `npm run typecheck` and `npm run lint` too.
5. In the sync PR description, list every dependency fix you had to make, and why, so the
   next person doesn't have to work out the same root cause again.

## Peer dependency conflicts (`ERESOLVE`)

Installs resolve peer dependencies normally: there is no `legacy-peer-deps` flag. It was added
in #32 to get past `next-auth`'s beta peer range not accepting `next` 16, and removed in #37
once `next-auth` 5.0.0-beta.32 accepted it. With the flag, npm skipped peer resolution, so a
mismatch only showed up later at `next build` as a generic `Cannot find module '<pkg>'`.

If a sync brings an `ERESOLVE`, read which package's peer range doesn't match, and fix it in
this order:

1. Bump the package asking for the peer, if a version that accepts it exists.
2. Pin the conflicting package with an entry in the root `package.json` `overrides`.
3. Only if neither works, install with `--legacy-peer-deps` for that one sync and open an issue.
   Don't bring the flag back in `.npmrc`: it hides every other conflict too.

## Known failure: `Cannot find module '<pkg>'` at `next build`

Find out which case `<pkg>` falls into:

| Case | Fix | Seen in |
|---|---|---|
| `apps/web` (or one of its deps) needs it at runtime, but `apps/web` doesn't declare it directly | Add it to `apps/web/package.json` dependencies | #32: `preact`, `preact-render-to-string`, `@panva/hkdf` (runtime deps of `@auth/core`) |
| It should be hoisted/deduped to a single version, but the install tree ends up with a missing or duplicate copy | Pin it as an entry in the root `package.json` `overrides` | #32: `react`, `react-dom` |

`npm ls <pkg>` shows where the package is (or isn't) resolved, and which package asked for it.
