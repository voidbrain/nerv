# Audit outputs

Read before you write an audit report or its scope manifest. Moved from [audit](audit.md) unchanged (F-133).

## Baseline and area results

- Baseline: state changed files, inputs, external dependencies and limits.
- A full audit reviews all active backlog records, checking merged CI and actual acceptance.
- Checked means the review was performed, not that all observed defects are fixed.
- Record method, evidence, exclusions and residual risks for every area.

## README result

The documentation area is checked only with a short README result (F-167-T01); that the commands it names exist is not one. Compare each README sentence on status, version, a count, "planned" and "used by" with the code, npm and the records, and list the finished features the README leaves out. Write in the report which statements were compared, which were wrong and which features were missing, and put the summary in the manifest as `areas.documentation.readme`.

Correct the README, or track each error like any finding. When nothing changes, add or update its line `<!-- README checked YYYY-MM-DD: nothing to change -->`: the commit starts the README's age in `check:freshness` again. Without a result, say under the area's limits that the README was "not compared", in these words, and why, or mark the area blocked. For reviews dated from 2027-02-01 `check:audits` counts a checked documentation area with neither as blocked; earlier reports stay as they are.

## When an audit is due

Also audit after serious regressions or repeated procedural conflicts. A targeted incident or narrow change can receive a scoped review; it does not reset unrelated areas or establish a completed full audit. Restart a pending audit when intervening changes invalidate its scope. Reuse earlier evidence only by naming its revision/scope and why it still applies. Age alone does not invalidate a finding or justify closing it.

Across repositories the solution coordinator's gap review and cross-project audit look; report their findings by link.

## Closing an audit

An optional `Reference` column of the finding table may cite an OpenCRE CRE ID or a version-pinned standard ID (for example `v1.01-C9.4.3`); never use an unpinned standard name or ID. A reference supplies context, not evidence of compliance.

Perform authorized feasible fixes with tests and record them; substantial refactors or feature additions follow their recorded scope/authorization. Close the audit outcome when its required review/report/tracking is complete, without closing product defects or unavailable human/device checks it discovered. End with remaining risks and next actions. No audit promises that all bugs, dead code or opportunities have been found.

## Outcomes

Each finding of the newest audit, and of every audit reviewed from 2026-12-30, has an outcome; `check:audits` refuses one without (F-173-T24). The one who audits gives it, never the owner: only money, taste or a risk to accept goes to the owner, as a step. The date of the audit, the outcome and its date are the finding's history.

- `{ "by": "fixed", "ref": "#12", "date": "2026-12-30" }`: the pull request, commit or step that repaired it.
- `{ "by": "step", "ref": "F-001-T02", "date": "…" }`: planned, in this backlog or another (`repo:F-001-T02`).
- `{ "by": "declined", "why": "…", "confirmed": "…", "date": "…" }` and `{ "by": "nothing", … }`: a reader on another model confirms both, and `confirmed` names that reader.

In a new audit it stands in the finding (`"outcome"`). A published manifest is not rewritten: its outcomes go in `docs/audits/outcomes.json`, by manifest and finding: `{ "2026-12-29-full.audit.json": { "A1": { … } } }`.

## Dated outputs

Build on the repository’s existing audit directory and conventions; do not create a parallel audit system. Preserve earlier reports and backlog IDs, explicitly reference relevant prior findings, and reconcile their current disposition against the active ledger. New metadata supplements existing reports; it does not retroactively certify their scope or change their original review date.

Always write the report `docs/audits/YYYY-MM-DD-topic.md` and its dated `.audit.json` scope manifest: `npm run new -- audit …` writes both to fill in. Published reports are immutable history; a later correction is a dated addendum, not a rewrite. The report includes baseline, full/scoped designation, scope/method, per-area results, findings, recommendations, backlog references, checks performed, deferred work and limits. Do not leave conclusions only in chat or CI logs.

The manifest keys areas by the IDs above, with the baseline's full commit SHA. Each area contains result, evidence and limits; blocked also names blocker. An optional `findings` list (written empty by `npm run new -- audit`) gives each finding as an item: a stable `id`, its `text` and its `evidence` (a repository path or URL, or `null`), so a reader such as a coordinator can serve findings one by one; the checker refuses an item without an id or text and a repeated id. Use actual review time, not just a new filename to reset freshness. The checker validates shape/age/scope, not whether the prose or revision claim is truthful. Configure audit.enforce=true when an actual area baseline is established; due areas then fail the check. Invalid manifests fail even in warning mode. Historical prose remains readable but unclassified until explicitly mapped in a new evidence-backed manifest; do not guess its scope from its date/title.
