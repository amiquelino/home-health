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

## Known failure: `Cannot find module '<pkg>'` at `next build`

The root `.npmrc` sets `legacy-peer-deps=true`, so every `npm install` (locally and in CI)
skips peer-dependency resolution. When an upstream version bump changes what a dependency
expects transitively, npm doesn't report the mismatch at install time. Instead, `next build`
fails later with a generic "module not found".

When this happens, find out which case `<pkg>` falls into:

| Case | Fix | Seen in |
|---|---|---|
| `apps/web` (or one of its deps) needs it at runtime, but `apps/web` doesn't declare it directly | Add it to `apps/web/package.json` dependencies | #32: `preact`, `preact-render-to-string`, `@panva/hkdf` (runtime deps of `@auth/core`) |
| It should be hoisted/deduped to a single version, but the install tree ends up with a missing or duplicate copy | Pin it as an entry in the root `package.json` `overrides` | #32: `react`, `react-dom` |

`npm ls <pkg>` shows where the package is (or isn't) resolved, and which package asked for it.

## Open question

Should installs drop `legacy-peer-deps`, so that a real peer conflict shows up as a readable
`ERESOLVE` error at install time? Doing so may expose other peer mismatches that the flag
hides today. Tracked in [#37](https://github.com/amiquelino/home-health/issues/37).
