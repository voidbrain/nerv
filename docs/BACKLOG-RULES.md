# Backlog maintenance rules

This is the authoritative update and review procedure for the [NERV Agency backlog](BACKLOG.md). AGENTS and README link here; keep procedural changes here rather than adding competing instructions elsewhere. The backlog's lifecycle table is the status quick reference. Archives and audits preserve dated evidence, not current state.

- [docs/BACKLOG.md](BACKLOG.md) is the current status ledger (with authoritative per-record sources when `workItems.enabled`; see [parallel work](agents/parallel-work.md)); [docs/BACKLOG-RULES.md](BACKLOG-RULES.md) is the procedure (statuses, human-action cues, record layout, CI reconciliation, closure (from F-154-T02 a closed record stays in place; the year archive is frozen), documentation ownership and the consistency check every PR records). Update the affected records in the same PR as the change, and run `npm run check:backlog`. When `workItems.enabled`, prefer reading `docs/work/records/<ID>.md` and `docs/work/tasks/<ID>-T*.json` over loading `docs/BACKLOG.md`, and keep `effort.basis` concise (1–2 sentences) without repeating shared boilerplate across tasks. With `workItems.views: "live"` (F-123) the record and step sources are the status, read through the live index: no ledger is committed or published (the checks build a git-ignored local copy), there is no ledger header, and the [ledger header](backlog/ledger-header.md) procedure does not apply; `check:freshness` matches each merged PR to the step that names it instead.

The rules are split by trigger so an agent reads only what its task needs (F-076). Every requirement is in one of these files; section names cited elsewhere ("BACKLOG-RULES, Review procedure") are headings there.

| Read before you | File | Sections |
|---|---|---|
| change any record | [records](backlog/records.md), with [human action](backlog/human-action.md) and [estimates](backlog/estimates.md) "Effort" | Record and evidence requirements (incl. "A bug fix starts with a failing test"), Data in JSON (evidence, PR history and check results on the step; the evidence and reconciliation logs are frozen from F-155-T02/T03), Records kept as JSON (fields, incl. mock, derived values and note fragments), Visual cues and table integrity |
| write or change a human-action line or the Issue / Reproduce / Check table | [human action](backlog/human-action.md) | Human-action line |
| add or start a step | [steps](backlog/steps.md) | Owner steps and the steps table, Optional explicit tasks and source-owned records |
| set a step's runner, areas, category, marks, proposals or notBefore | [step fields](backlog/step-fields.md) | Optional step fields |
| plan a feature up front or change an adopted plan | [feature plans](backlog/feature-plans.md) | Optional upfront feature plans |
| record, build or close a feature with an approved mock | [feature plans](backlog/feature-plans.md) | Approved mocks |
| set effort, close a step or re-estimate open steps | [estimates](backlog/estimates.md) | Effort, Estimate calibration |
| reconcile the backlog or review records | [review](backlog/review.md) | When to update and review, Review procedure |
| move the ledger header, add a backlog reconcile entry or edit Other changes (not with live views) | [ledger header](backlog/ledger-header.md) | Ledger header |
| track the outcome of a procedure | [outcomes](backlog/outcomes.md) | Procedures and tracked outcomes |
| change documentation | [documentation](backlog/documentation.md) | Documentation consistency |
| close a record (it stays in place from F-154-T02) or read the frozen archive | [closure](backlog/closure.md) | Closure and archives |
| touch another repository or a solution | [ownership](backlog/ownership.md) | One repository, one backlog (Ownership rejection and dependency direction, Solution coordinators) |
| add a prerequisite or reorder the queue | [ordering](backlog/ordering.md) | Linked prerequisites (optional), Optional work queue |
| pin or run an evaluation dependency | [evaluations](backlog/evaluations.md) | Evaluation dependencies |
| merge a PR that closes a P1 record or changes a harness file | [pull requests](agents/pull-requests.md) | Independent review |

## NERV

Moved from AGENTS.md and docs/backlog/review.md (owner decision 2026-11-14, rule-load budgets).

- [docs/BACKLOG.md](BACKLOG.md) is the generated current-status ledger; authoritative per-record sources live in `docs/work/records/` and layout in `docs/work/layout.json` (see [parallel work](agents/parallel-work.md)); [docs/BACKLOG-RULES.md](BACKLOG-RULES.md) is the procedure (statuses, human-action cues, record layout, CI reconciliation, closure (from F-154-T02 a closed record stays in place; the year archive is frozen), documentation ownership and the consistency check every PR records). Update the affected records in the same PR as the change, and run `npm run check:backlog`. Prefer reading `docs/work/records/<ID>.md` and `docs/work/tasks/<ID>-T*.json` over loading `docs/BACKLOG.md`, and keep new `effort.basis` entries to 1–2 sentences. <!-- project -->
- [docs/areas.json](areas.json) lists this project's areas in order, with scope and acceptance; every open step names its area in `areas`, and the coordinator orders the areas across projects and reports a step tagged with an unknown area. The milestone roadmap was archived on 2026-12-03 ([archive](archive/roadmap-2026.md)). <!-- project -->
- The header under the title is at most two lines of at most 400 characters: the latest reconciliation (main commit, PRs and their CI), generated from the newest entry of the reconciliation log since harness 8.1.0, then the links. When it moves to a newer `main`, the sentence it replaces goes to the top of [docs/archive/reconciliation-<year>.md](archive/reconciliation-2026.md); `npm run check:recap` enforces the limit. <!-- project -->
