# Safe application upgrades (F-005-T06)

2026-11-11, baseline main `b68802d`. Scope: the one per-user NERV service (launchd `io.nerv.agent` on the selected Mac) with its single checkout, data home and SQLite database. The brain and nervous processes are children of that service and upgrade with it. Local model engines are F-005-T08; Windows and Linux adapters are T09/T10. The first slice added a reader contract and a review-only rehearsal; the second makes the rehearsal a journaled step of every update. The third slice widens admission to application changes that leave the schema where it is.

## Why a rehearsal, not a marker

The [service review](../reviews/2026-11-10-mac-service.md) rejected update compatibility read from text markers. A candidate revision declaring "I read schema 6" proves nothing about what its reader does to existing data. The evidence that matters is the candidate reader opening the actual data and an independent comparison of the result, before the checkout, its dependencies or the live database change.

Alternatives considered: trust a version field in the candidate tree; rejected as marker-only. Migrate the live database and roll back on failure; rejected because rollback is a restore (F-062) and a half-migrated database is uncertainty, not a retry. Diff allow-lists beyond documentation; rejected because a changed reader cannot be judged by its paths.

## Reader contract

`src/upgrade-contract.ts` holds `readerSchema` (newest schema this revision reads and writes) and `minimumServiceSchema` (oldest schema the service lifecycle accepts). `Store` and the lifecycle adapter read these values instead of their own literals, and `test/upgrade-rehearsal.test.ts` binds them to behaviour: the Store refuses `readerSchema + 1`, and a fresh database lands inside the range. A revision that changes schema support changes the contract, its migration and those regressions in one reviewed change.

## Rehearsal

`nerv nodes upgrade-rehearse --backup ABS-DIR [--out FILE]` runs the reader of the checkout it is invoked from on a private copy of a backup in the lifecycle layout (`database.sqlite`, optional `config.json` and `manifest.json`, as written by the update backup step under `~/.nerv-lifecycle/backups/`).

1. The backup must be a private, symlink-free directory owned by the user. A directory holding a live database (`nerv.sqlite`, `nodo.sqlite`, or WAL/journal files) is refused. If a manifest is present its database digest must match. A lifecycle backup also holds copies of credentials; the rehearsal copies only `database.sqlite` and `config.json` and never reads the others.
2. Two copies go to a new private temporary directory; their digests must equal the source. Only the copies are opened; the backup stays byte-identical. The directory is removed afterwards.
3. The actual schema and integrity of the input are checked against the contract **before** the reader runs. Outside the range, nothing runs.
4. The real `Store` opens the working copy with the copied `config.json` as its data home, so root-binding and other configuration checks are the real ones. It opens the copy **twice**, because a service restarts.
5. After each open the untouched copy and the working copy are compared read-only: integrity, foreign keys, schema direction, every table, column, index and trigger still present (the append-only triggers are safeguards), id counters not lowered, and every existing row still present under the same key **and row id** (inbox row ids are channel cursors; a table rebuilt without row ids is reported). Search indexes (FTS5) are compared by row count; only their five internal shadow tables are skipped. The second open must also leave every table's row count as the first open left it.

The report carries the source digest, schemas, table and row counts and blockers; never row content. A reader failure is reported with its fixed message; a parse failure is reported without the text it quotes. `forwardOnly: true` means the reader moved the schema forward: the installed revision may no longer read that data, and undoing it is a separately reviewed restore. Renumbering or dropping existing rows is reported even for an intended migration: that case needs its own review rather than a relaxed check.

## Rehearsal inside the update operation

Baseline main `ee9cbb6`. An update now runs `backup`, `fetch`, **`rehearse`**, `checkout`, `dependencies`, `build`, `start`, `verify`, each journaled as started and completed under the operation's fence.

1. The pinned revision is exported with `git archive` into `~/.nerv-lifecycle/staging/<plan digest>` (private) and unpacked there. It is never checked out: the installed checkout and its dependencies stay as they are. The export is removed when the step ends.
2. The candidate's reader is its own file `src/upgrade-reader.ts`, run as a separate process from the exported tree: `node src/upgrade-reader.ts DATABASE HOME`. It opens the private copy with that tree's real `Store` and prints nothing. The entry is part of the contract: a tree without it fails the rehearsal.
3. The copying, the schema and integrity checks and the comparison are the **installed** revision's code, on the backup this same operation took. The candidate does not judge itself.
4. The receipt records the rehearsal (source digest, schemas, counts, blockers; no row content).
5. A reported blocker ends the operation with state `refused`. Source, data and service are re-inspected as unchanged first, and the claim on the service is released in the same transaction, so the installed revision can be started again with a fresh `start` plan and no recovery release. Replaying the plan returns the refusal.
6. Anything else stays `uncertain` as before: the export failing, the source or runtime changing during the step, or the handler being interrupted.

The handler identity in a plan now also covers `src/upgrade-rehearsal.ts`, so a plan made under another comparison is refused.

Alternatives considered: let the candidate tree run the whole rehearsal and report; rejected because a faulty candidate would then also own the comparison. `git worktree add` for the export; rejected because it writes into the installed checkout's Git metadata. Treat a blocker as `uncertain`; rejected because the outcome is known and a held claim would block starting the unchanged service until a manual release.

## Admission beyond documentation

Baseline main `6a960bf`. `nodes lifecycle-inspect --action update --revision FULL-SHA` now admits two kinds of revision, with the actual database schema inside the contract range in both cases:

Every candidate must be a commit (not a tag object) that **descends from the installed revision**. An ancestor or an unrelated line is refused, documentation-only or not, so there is no downgrade through this path. Then:

1. **Documentation only**: the diff from the installed revision touches only `docs/` and `README.md`. Nothing more is asked.
2. **An application change**, when both of these also hold before any effect:
   - the candidate tree carries the reader entry `src/upgrade-reader.ts`, so there is something to rehearse;
   - the candidate's `package.json` declares a Node range in the plain `>=X.Y.Z` form and the service's own Node meets it. Another form, or none, is refused rather than guessed.

Admission lets the attempt start; it does not vouch for the data. Inside the operation the rehearsal still decides. In the fourth slice (**T06h / F-005-T15**), when the exported candidate tree carries `src/upgrade-contract.ts`, rehearsal evaluates the candidate reader against the candidate's declared `readerSchema` and `minimumServiceSchema` bounds (refusing any candidate that writes a schema beyond its own declared contract or lowers the schema). When a candidate's reader moves `PRAGMA user_version` forward (`forwardOnly: true`) without losing tables, columns, rows, row ids, or sequence counters, `rehearse` verifies that this operation's backup (`~/.nerv-lifecycle/backups/<digest>/database.sqlite`, `manifest.json`, and backed-up home files) is present, private, and matches the rehearsed source digest and schema before `checkout` is allowed.

The candidate commit must already be in the checkout when the plan is made (`git -C CHECKOUT fetch origin FULL-SHA`), because admission reads its tree. The `fetch` step therefore uses the local commit and contacts `origin` only if the commit is missing; it never prompts for credentials. (Before the [T06e review](../reviews/2026-11-12-update-path.md) it always fetched, so a network failure left an unchanged service `uncertain`.)

The started candidate passes the startup fence through the live applying handler's identity, the plan's fence and nonce and the exact launchd registration, not through the plan's handler identity: an update to a revision that changes the lifecycle code itself would otherwise always be refused at start (T06e review, B1). Install, start, stop and uninstall plans still require the same handler.

Dependencies are installed with `npm ci --engine-strict --ignore-scripts`: an admitted candidate may change the lockfile, and package install scripts are neither reviewed by the rehearsal nor needed by this project's build. `npm run build` and the started service do run candidate code as the owner, with access to the live data home; the pinned revision is what authorises that.

If `dependencies`, `build`, `start`, or post-start `verify` fails after the checkout moved, the operation stays `uncertain` as for any interrupted update. Recovery **never runs automatically**, and the previous revision is **never started on forward-migrated data**:

- **Same-schema updates (`forwardOnly: false` and live schema unchanged):**
  1. Inspect whether the candidate is registered or running (`launchctl print gui/UID/io.nerv.agent`). If it is, stop it before anything else (`launchctl bootout gui/UID/io.nerv.agent`), and confirm no descendant process remains.
  2. If `dependencies` failed or timed out, `npm ci` may already have removed `node_modules`, and the CLI cannot load without it. Run `npm ci --ignore-scripts` in the checkout as it is (the candidate) first, so the next step can run. Do not run the service from it.
  3. Reconcile and release the operation with that evidence (`nodes lifecycle-release`). Release inspects the service itself and is refused while it is still registered or running, or if the update was `forwardOnly` or changed the live database schema.
  4. Check out the previous revision by hand, then `npm ci --ignore-scripts && npm run build`. Both are needed: `npm ci` replaced `node_modules`, and the lifecycle only checks that a build exists, not which revision built it.
  5. Apply a fresh `start` plan.

- **Forward-migrating updates (`forwardOnly: true` or live schema changed, F-005-T15):**
  1. Inspect and stop the service and all descendants before anything else.
  2. Never start the previous revision on forward-migrated data; `nodes lifecycle-release` is refused whenever `forwardOnly: true` or the live schema changed, and `nodes lifecycle-inspect --action start` blocks while the schema exceeds the previous revision's `readerSchema` or the operation lock is held.
  3. If `node_modules` is missing, run `npm ci --ignore-scripts` so the CLI can load; do not start the service.
  4. Check out the previous revision (`before.revision`) by hand with a clean working tree and run `npm ci --ignore-scripts && npm run build`.
  5. Run explicit owner-invoked recovery:
     `nodes lifecycle-recover --receipt FILE --evidence FILE --confirm-backup-restore DIGEST`
     This verifies that the service and descendants are stopped, the applying handler PID is dead, service ownership (`definition === 'owned'`, `!legacy`) has not drifted, no unresolved worker/outbox effects (`!pending`) exist in the live database, the previous revision is checked out cleanly and built, and the operation backup (`~/.nerv-lifecycle/backups/<digest>/`) matches its `manifest.json` digests and `PRAGMA quick_check === 'ok'` at `before.schema`. It stages the backup files into the data home, atomically replaces `nerv.sqlite` and backed-up config/credential files, removes stale `-wal`/`-shm`/`-journal` sidecars, verifies the restored database, records `restoredBackup` in the released receipt, and releases the lifecycle lock.
  6. Apply a fresh `start` plan on the restored previous revision and schema.

An `update` plan back to the previous revision is refused as a downgrade by design. General snapshot/archive restore outside an uncertain update's operation backup remains a separately reviewed step (F-062).

Alternatives considered: allow-listing more paths; rejected earlier, a changed reader cannot be judged by its paths. Reading the candidate's contract values from its source; rejected as a marker, the rehearsal shows what the reader does. A full semver range evaluator; rejected for now, one plain form covers this project and anything else fails closed.

## What this does not establish

- The standalone `upgrade-rehearse` command trusts the checkout it runs from. Inside an update the candidate tree is the pinned one and the result is bound to the plan digest.
- The exported tree has no installed dependencies. A candidate reader that needs an npm package fails and the update is refused; today's reader needs none. The reader runs as the owner's user, like the revision would after checkout.
- An interrupted step can leave `~/.nerv-lifecycle/staging/<plan digest>` and its `.tar` (private); remove them after reconciling the operation.
- It does not test dependencies, the build, the runtime after start, in-flight worker or outbox state, or configuration files other than `config.json`.
- Row presence is not content equality: a reader that rewrites values, or changes a column's type or an index's or trigger's definition while keeping its name, is not detected. Search indexes are checked by count, not content.
- An interrupted run (SIGINT/SIGKILL) can leave the private working copy (mode 0700/0600) in the temporary directory; remove `nerv-rehearsal-*` there. Two full copies are made with no free-space check.
- Ownership checks and the later copy are separate steps; another process of the same user could swap files in between. The digest check after copying bounds this, and no other user can.
- Lifecycle plans bind the handler file and the contract values; a change elsewhere in the reader is covered by the pinned clean revision, not by the handler identity.
- POSIX ownership only; Windows is refused until T09.

## Remaining T06 work

1. Done (second slice, above): journaled `rehearse` step between `fetch` and `checkout`.
2. Done (third slice, above) for upgrades that keep the schema: descendant-only, reader entry and engine range.
3. Done (T06g / F-005-T14): post-start acceptance (`verify` queries `/api/doctor` and records `receipt.health`). Since B-364 it asks again until a 90 s start-up deadline, each try bounded to 5 s, so a service still warming up is not uncertain; a healthy answer passes at once, another build or base ends the wait, and `receipt.health.waitedMs` and a failure naming the deadline record the wait.
4. Done (T06h / F-005-T15): forward-migration admission with candidate `src/upgrade-contract.ts` bounds, verified operation backup gate before `checkout`, refusal to release or start the previous revision on migrated data, and explicit owner-invoked recovery (`nodes lifecycle-recover --confirm-backup-restore DIGEST`).
5. One owner-selected target trial on the Mac host (`F-005-T15` owner acceptance).

## Review

[Independent review of the update path, 2026-11-12](../reviews/2026-11-12-update-path.md) (T06e, PRs #257, #258 and #262 as merged): two blockers (the startup fence refused an update that changes lifecycle code; the recovery order could not run after a failed `npm ci`) and five should-fix items, of which release-while-running and the network fetch are fixed with failing regressions first; the rest are recorded there.

[Independent review, 2026-11-11](../reviews/2026-11-11-upgrade-rehearsal.md): one blocker (real lifecycle backups were refused) and nine comparison/safety gaps, each with a committed failing regression before its fix. The second slice (journaled step, `refused` state) has not had an independent review yet; it is due before admission widens (step 4).
