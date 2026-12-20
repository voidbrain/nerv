# Package requests (F-228)

Status: accepted 2026-12-14 (owner, chat, F-228-T02: "yes" to pre-approving packages already used in his repositories). Written as the design note F-228-T01 after the request and the gate (F-228-T03) and the install (F-228-T04) landed in #1685; it records what they do and why, so later changes (F-228-T05 to T07) keep the same threat model.

## Problem

A job's command list allows `npm ci --offline` only: no `npm install`, no network (`src/job-commands.ts`, B-375, [coding-jobs](coding-jobs.md)), so an agent never pulls code the owner has not seen. A step whose acceptance adds a package therefore stopped and waited for the owner by hand (FPVBuddy F-008-T02, Bricks F-037-T01, Grover F-027-T01 on 2026-12-14). The fix must keep that rule for the job and add one controlled path outside it.

## Flow

1. **Request.** The job ends its final text with one line: `NERV-PACKAGE-REQUEST {"name":"…","version":"1.2.3","dev":true,"why":"…"}`. `parsePackageRequest` (`src/package-request.ts`) accepts only those four keys; the name must be an npm name, the version exact (no range, tag, URL or path), `why` is required, stripped of control characters and cut to 200 characters. The last request line wins; a malformed line is an error the job is told about, never guessed at.
2. **Gate.** `GateVerdict` is one of three:
   - **Pre-approved**: the package at that exact version (and the integrity seen) is in a lockfile that has landed on the origin default branch of another of the owner's repositories (for example `@voidbrain/bricks`, Angular). NERV runs `git fetch` on each of them first (30 s timeout); a failed fetch counts nothing, so a stale checkout never approves and never blocks: the request goes to the owner.
   - **Allowlisted**: the name and version are on the owner's allowlist (config `codingPackages`).
   - **Owner**: anything else, including a known name at a changed version. It needs the owner's tap on a Telegram card (F-228-T05).
3. **Install, outside the job sandbox** (`src/package-install.ts`). In a fresh temporary folder with no `.npmrc` and no `node_modules`, npm resolves the package from the public registry with `--ignore-scripts`, no user or global npm config and the registry named. NERV then fills npm's cache so the job's `npm ci --offline` finds the tarballs, commits only `package.json` and `package-lock.json` on the job branch, and restarts the job.
4. **Lane.** A lane (F-223, [lane-approval](lane-approval.md)) covers starts, never packages: a request from a lane job goes through the same gate and an unknown package still needs the owner.

## Threat model

The job wrote its branch and chose its words, so nothing it produced is trusted. The install runs with NERV's network and the owner's cache; the gate is the new control.

| Threat | Control |
|---|---|
| An install script runs code | `--ignore-scripts` on every npm call; the job's own `npm ci --offline` runs with scripts off too. Tested: no script runs. |
| A package name or version smuggles a URL, path, git ref, alias or range | Exact version and npm name regexes; every dependency spec on the job branch must be a registry version or range (`REGISTRY_SPEC`), including `overrides`. |
| The job edits its lockfile to point at another host | Every lockfile entry that differs from the one on origin must resolve from the public registry with a sha512 integrity and pass the gate itself; checked before and after npm runs. |
| The install changes more than the named package | After npm: `package.json` differs only by the named dependency, nothing already locked changes, every new entry passes the same checks. |
| Local git state is forged (refs, objects, hooks, fsmonitor) | Reads use `GIT_GUARD` (no fsmonitor, no auto maintenance); objects are verified to hash to their name (B-392); the commit uses the job's Git folder by name (B-390). |
| A stale checkout approves a package | Fetch first; a failed fetch counts nothing. |
| A lane or standing approval smuggles an unknown package | The gate takes no lane and no job; only the three verdicts above decide. |
| The owner is shown a misleading card | The card names the package, exact version, dev or not, and the (cleaned, 200-character) reason; it expires, and an expired card installs nothing. |

Not covered, on purpose: a malicious package at an approved name and version (the registry's and the owner's other repositories' trust); a package's runtime code, which the owner reviews as code in the PR.

## Tests

`test/package-request.test.ts` and the install tests cover a pre-approved, an allowlisted, an unknown and a changed-version request, and that no install script runs. Follow-ups: F-228-T05 (the Telegram card), F-228-T06 (onto the B-390/B-392 job git), F-228-T07 (workspaces).
