# Package requests (F-228)

Status: accepted 2026-12-14 (owner, chat, F-228-T02: "yes" to pre-approving packages already used in his repositories). Written as the design note F-228-T01 after the request and the gate (F-228-T03) and the install (F-228-T04) landed in #1685; it records what they do and why, so later changes (F-228-T05 to T07) keep the same threat model.

## Problem

A job's command list allows `npm ci --offline --ignore-scripts` only: no `npm install`, no network (`src/job-commands.ts`, B-375, [coding-jobs](coding-jobs.md)), so an agent never pulls code the owner has not seen. A step whose acceptance adds a package therefore stopped and waited for the owner by hand (FPVBuddy F-008-T02, Bricks F-037-T01, Grover F-027-T01 on 2026-12-14). The fix must keep that rule for the job and add one controlled path outside it.

## Flow

1. **Request.** The job ends its final text with one line: `NERV-PACKAGE-REQUEST {"name":"…","version":"1.2.3","dev":true,"why":"…"}`. `parsePackageRequest` (`src/package-request.ts`) accepts only those four keys; the name must be an npm name, the version exact (no range, tag, URL or path), `why` is required, stripped of control characters and cut to 200 characters. The last request line wins; a malformed line is never guessed at: the job is not told, and the owner gets a notice that NERV cannot read the request (`src/coding-job-runner.ts`).
2. **Gate.** `GateVerdict` (`src/package-request.ts`) is `'pre-approved' | 'owner' | 'refused'`:
   - **Pre-approved**: the package at that exact version is in a lockfile that has landed on the origin default branch of another of the owner's repositories (for example `@voidbrain/bricks`, Angular), or the name and version are on the owner's allowlist (config `codingPackages`). NERV runs `git fetch` on each of those repositories first (30 s timeout); a failed fetch counts nothing, so a stale checkout never approves and never blocks: the request goes to the owner.
   - **Owner**: anything else, including a known name at a changed version. Today NERV sends the owner a "needs your approval" notice and nothing installs or restarts; the job ends. The Telegram card the owner taps to approve is coming in F-228-T05 (open PR #2104).
   - **Refused**: a known name and version whose registry integrity differs from the one another repository uses. The install stops and nothing is committed.
3. **Install, outside the job sandbox** (`src/package-install.ts`). In a fresh private folder in NERV's own data folder, where no coding job may write (B-651-T01), named to npm with `--prefix`, with no `.npmrc` and no `node_modules`, npm resolves the package from the public registry with `--ignore-scripts`, no user or global npm config and the registry named. NERV then fills npm's cache so the job's `npm ci --offline --ignore-scripts` finds the tarballs, commits only `package.json` and `package-lock.json` on the job branch, and restarts the job, at most `MAX_PACKAGE_RESTARTS` (3) times per job (`src/coding-job-runner.ts`).
   Before a card, the same runs as a look (B-651-T01): what the gate or the install would refuse goes back to the job, and the card stands for the checksum the look found, which the install must find too. Only the registry, a web address or a package file is fetched.
4. **A newer version of a dependency** (B-640-T02, `src/package-upgrade.ts`). A request may name a package that package.json already lists, at a newer version. It always goes to the owner's card, also when another repository uses the new version or it is on the allowlist; the card says which version it replaces. That version is read from the default branch on origin, never from the job's branch or words. Whether the package is new or in use is read there too, and at the commit where the job's branch left it (B-640-T03), and nothing is taken for new when they cannot be read. A same or older version, a package in more than one list or in `optionalDependencies` or `peerDependencies`, and a branch that differs from the default branch there are refused before any card. The install reads all of it again and stops when it is no longer what the card said; the package stays in the list it is in, and its own lockfile entry is the only one already there that may change. An upgrade that also moves or removes another locked package is refused: a session outside the queue does it.
5. **Lane.** A lane (F-223, [lane-approval](lane-approval.md)) covers starts, never packages: a request from a lane job goes through the same gate and an unknown package still needs the owner.

## Threat model

The job wrote its branch and chose its words, so nothing it produced is trusted. The install runs with NERV's network and the owner's cache; the gate is the new control.

| Threat | Control |
|---|---|
| An install script runs code | NERV's own install: `--ignore-scripts` on every npm call (`npm_config_ignore_scripts`, `src/package-install.ts`); tested, no script runs there. The job's own install is the same: the job command list accepts `npm ci` only as exactly `--offline --ignore-scripts` (`src/job-commands.ts`, B-473-T01); a bare `npm ci --offline` is refused, so an approved package's install scripts never run in the job sandbox (tested in `test/job-commands.test.ts`). |
| A package name or version smuggles a URL, path, git ref, alias or range | Exact version and npm name regexes; every dependency spec on the job branch must be a registry version, range or tag (`REGISTRY_SPEC` lets only those characters through: no `:` or `/`), including `overrides`. |
| A package at a known name and version comes from the registry with different contents | The `refused` verdict: a registry integrity that differs from the one another repository's landed lockfile uses stops the install (tested). |
| The job edits its lockfile to point at another host | Every lockfile entry that differs from the one on origin must resolve from the public registry with a sha512 integrity and pass the gate itself; checked before and after npm runs. |
| The install changes more than the named package | After npm: `package.json` differs only by the named dependency, nothing already locked changes (in an upgrade: but the package's own entry), every new entry passes the same checks. |
| Local git state is forged (refs, objects, hooks, fsmonitor) | Reads use `GIT_GUARD` (no fsmonitor, no auto maintenance); objects are verified to hash to their name (B-392); the commit goes through `commitOnJobTip`, plumbing in a Git folder of NERV's own (B-392). |
| A job names a false old version, or an older one as an upgrade | The old version comes from the default branch on origin and is bound to the card; only a newer version passes; checked before the card and again before npm runs. |
| A stale checkout approves a package | Fetch first; a failed fetch counts nothing. |
| A lane or standing approval smuggles an unknown package | The gate takes no lane and no job; only the verdicts above decide, and only `pre-approved` installs. |
| A job asks for packages without end | At most `MAX_PACKAGE_RESTARTS` (3) restarts per job for packages; then the install stops. |
| The owner is shown a misleading request | Today's notice names the package, exact version and the (cleaned, 200-character) reason. Planned in F-228-T05 (open PR #2104), not on main yet: a card with the same details that expires, and an expired card installs nothing. |

Not covered, on purpose: a malicious package at an approved name and version (the registry's and the owner's other repositories' trust); a package's runtime code, which the owner reviews as code in the PR.

## Tests

`test/package-request.test.ts` and `test/package-install.test.ts` cover an upgrade (B-640-T02), a pre-approved, an allowlisted, an unknown, a changed-version and an integrity-mismatch (`refused`) request, and that no install script runs. Follow-up: F-228-T05 (the Telegram card, open PR #2104). F-228-T06 (onto the B-392 job git, #2110) is implemented and F-228-T07 (workspaces, #1856) is closed.
