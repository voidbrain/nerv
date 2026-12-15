# Audit outputs

Read before you write an audit report or its scope manifest. Moved from [audit](audit.md) unchanged (F-133).

## Dated outputs

Build on the repository’s existing audit directory and conventions; do not create a parallel audit system. Preserve earlier reports and backlog IDs, explicitly reference relevant prior findings, and reconcile their current disposition against the active ledger. New metadata supplements existing reports; it does not retroactively certify their scope or change their original review date.

Always write the report `docs/audits/YYYY-MM-DD-topic.md` and its dated `.audit.json` scope manifest: `npm run new -- audit …` writes both to fill in. Published reports are immutable history; a later correction is a dated addendum, not a rewrite. The report includes baseline, full/scoped designation, scope/method, per-area results, findings, recommendations, backlog references, checks performed, deferred work and limits. Do not leave conclusions only in chat or CI logs.

The manifest keys areas by the IDs above, with the baseline's full commit SHA. Each area contains result, evidence and limits; blocked also names blocker. An optional `findings` list (written empty by `npm run new -- audit`) gives each finding as an item: a stable `id`, its `text` and its `evidence` (a repository path or URL, or `null`), so a reader such as a coordinator can serve findings one by one; the checker refuses an item without an id or text and a repeated id. Use actual review time, not just a new filename to reset freshness. The checker validates shape/age/scope, not whether the prose or revision claim is truthful. Configure audit.enforce=true when an actual area baseline is established; due areas then fail the check. Invalid manifests fail even in warning mode. Historical prose remains readable but unclassified until explicitly mapped in a new evidence-backed manifest; do not guess its scope from its date/title.
