# Solution profile

Optional coordination for one solution composed of multiple repositories. Use a dedicated coordinator repository even for a small solution when that is the owner's preference. Apply `core/` there, then the `solution/` fragment. Apply relevant stack add-ons to each component independently. This profile creates no actual consumer repositories and requires none for the template's own release.

Moved to solution refresh and adoption (`docs/agents/solution-refresh.md`): "Verification", "Reading backlogs", "Live index", "Adoption and CI". Only the coordinator receives that page, `tools/solution.mjs` and `tools/backlog-index.mjs` (the `solution/` fragment, B-129, F-110), so this page names them as paths; the coordinator's `docs/SOLUTION.md` links them.

## In short

Moved from AGENTS.md in 3.3.0, unchanged in substance; AGENTS keeps the trigger.

Read available solution context (this profile) when configured/relevant; missing coordinator access does not block independent component work. A solution coordinator owns contracts, compatibility and integration acceptance in its own backlog; components own implementation and their independent acceptance. Link records using repository-qualified IDs and derive views from source ledgers without copying editable statuses or averaging completion. A reusable master never waits for downstream adoption. Source revisions, unavailable inputs and dirty snapshots remain explicit.

## Sources of truth

- The reusable harness owns generic rules/tools and stays independent of its users.
- The coordinator owns its solution backlog, architecture, compatibility/contracts and end-to-end integration acceptance. Its dependency on component releases is legitimate composition, not a reusable master depending on consumers.
- Components own implementation, tests, releases and their project backlogs. Close each component record on its own criteria even if solution integration remains pending. Never mirror editable status/history into the coordinator.
- The coordinator's live index reads source backlogs (F-122 retired the generated dashboard). Its views are replaceable derived evidence, with source revisions. Nobody edits a view to change a project's status. It neither changes any source nor computes an average/combined completion percentage.

Read generic instructions, then available solution contracts/context and the current project's instructions. Link authoritative facts instead of copying them. A solution adds context; it does not silently override project rules or authorize modifying another repository. Respect explicit user instructions and surface genuine conflicts. Missing coordinator/device access does not block independent component work.

## Manifest and component context

The coordinator's `.harness.json` contains:

```json
{"stacks":["core","solution"],"solution":{"role":"coordinator","manifest":".solution.json"}}
```

`.solution.json` has `schemaVersion: 1`, a solution `name`, coordinator `repository` (`owner/name`), an optional `backlog` path, an optional `id` (lowercase, default `solution`: the prefix of the coordinator's own records, `solution:F-002`; set `"id": "coordinator"` to write `coordinator:F-002`), optional `emoji` and `label` for the coordinator, and a `repositories` array. Each component has a unique lowercase `id`, GitHub `repository`, explicit local checkout `path`, branch/tag/commit `ref`, optional `backlog` (default `docs/BACKLOG.md`), `archives` (explicit file list, default empty), `emoji` (a short string marking the project wherever a view shows it) and `label` (the name shown for its rows: at most 40 characters, no Markdown or table characters; references keep the ID; the coordinator's defaults to its `id`). `check` refuses an emoji or label outside those limits; the live index shows them. Paths to backlog/archive files stay within their owning repository. Component checkout paths can be outside the coordinator; reads are allowed, writes are not.

The manifest may also contain an optional `integrations` object (same schema as `.harness.json`) for solution-scoped MCP recommendations; project selections explicitly override matching IDs. Runtime availability is still checked per host/session.

A component can point to available coordination context without adopting the solution stack:

```json
{"solution":{"role":"component","id":"client","manifest":"../coordination/.solution.json"}}
```

Portable repository/ref references are versioned; machine-specific checkout arrangements and credentials may use local workspace configuration or an explicit `--manifest=PATH` at invocation. Do not store an absolute personal path or secret as shared project content. The helper does not clone, fetch, change branches or repair repositories automatically.

## Solution order

An optional `order` in `.solution.json` names a coordinator JSON file (for example `docs/solution-order.json`) holding the owner's order across the solution: `{"items": [{"ref": "api:F-101", "note": "optional"}]}`, the items in rank order, each a record (`api:F-101`) or a step (`web:F-012-T03`) with an optional note. Data is JSON, prose stays in Markdown (F-124): a coordinator whose order is still the numbered Markdown list runs `node tools/solution.mjs migrate-order` once; it writes `solution-order.json` beside the Markdown file and points `order` at it, and the Markdown file keeps its prose. The rules:

- Take the first ready item in the order. Work not listed follows each repository's own priority.
- The order changes only by an owner instruction, landed as a PR in the coordinator. One exception (B-058): an item that closed in its repository (a record that closed, or a step completed) leaves the order in a coordinator PR without that instruction.
- The order never skips a prerequisite or an owner decision: an item whose step waits on either is not ready, whatever its place.
- The list holds references only, never status: the state comes from the owning backlogs at the commits the live index reads.

`node tools/solution.mjs check` validates the list offline, without reading any component: the syntax, known manifest IDs (`solution` included), duplicates and numbering from 1.

## Backlogs and links

The coordinator uses the same compact B-/F- record format and validator as any project. Its own records describe integration outcomes, shared-contract decisions or coordination. Add `| Components | client:F-012, api:B-004 |` in a record's details metadata. IDs are repository-qualified using exact manifest IDs; `solution` is reserved for the coordinator. Components may use a `Solution` field to link back; that does not copy acceptance ownership. No foreign implementation action belongs in the coordinator record. A component step that waits on a step of another component names it in its task file's `dependsOn` as `<repo>:<STEP-ID>` with the same manifest ID ([ordering](../backlog/ordering.md)); the component never reads the other repository.

How `tools/solution.mjs check` reads each backlog (layouts, built views) is in solution refresh (`docs/agents/solution-refresh.md`), "Reading backlogs". The owner view, runway, gap review and audits across the solution are the coordinator's live index (F-122 retired the generated dashboard and its pages).
