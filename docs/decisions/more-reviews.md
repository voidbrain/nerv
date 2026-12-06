# More periodic reviews: improvements from outside, suitable models

**Proposed 2026-12-06, for the owner's yes or no per review (F-180-T02).** Owner 2026-12-05 in chat: "missing something? like the 'find interesting improvements, check others...', 'find suitable models'? any else?", then "other unique procedures to list?", "any other project specific?".

Today every project runs the same five periodic reviews (audit every 7 days; maintenance; token, architecture and skills every 30 days, `reviews.<name>.days` in `.harness.json`), and the coordinator's `project_health` adds activities (rule review, behaviour checks, coverage, estimate calibration, work usage, backlog freshness, CI health, flaky tests, security alerts, dependency currency, housekeeping, owner queue). None of them looks outside the projects for ideas, and none looks for better models for NERV's roles.

## 1. Improvements from outside

| | |
|---|---|
| **What it reads** | Release notes and changelogs of the tools and frameworks each project uses (its `package.json` and lock file: Angular, Node, TypeScript, Playwright, the MCP SDK, Ollama), the comparable projects the owner names in the review's own list, and the latest Gauntlet results (which packs fail, on which models). |
| **How often** | Every 30 days per project, like token, architecture and skills (`reviews.improvements.days: 30`). |
| **Result** | Proposals only: each one names what it saw, where (link), what it would change in this project, and an estimate. It never changes code, rules or records; an accepted proposal becomes a record in the owning repository through the Summary's Accept (Summary v2). |
| **Owner of the procedure** | Harness template, for every project: `docs/agents/improvements-review.md`. The list of comparable projects is per project (`reviews.improvements.watch` in `.harness.json`). |
| **Result document** | `docs/reviews/improvements/<YYYY-MM-DD>.md` in each project. |
| **In Summary** | A column "Improvements" with the usual mark (fine, due, overdue, never run); its panel lists the proposals with To check, Accepted or Declined (F-166-T10) and the plain name "Ideas from outside: what others ship that this project could use" (F-166-T09). |

## 2. Suitable models

| | |
|---|---|
| **What it reads** | New local models (Ollama library) and cloud models (the providers NERV is configured for) that fit NERV's roles (Misato, the pilots, coding agents) and the Gauntlet packs each role uses, including the Italian cases. |
| **How it measures** | A candidate is run through F-155's pilot tests (the ledger of passing cases per pilot and model) before any proposal; a model that was not measured is listed as "not measured", never proposed. Real-model runs need the owner's approval, as for any evaluation run. |
| **How often** | Every 30 days, once per solution (the roles and packs are NERV's; other projects use NERV's result). |
| **Result** | Proposals only: per role, the current model and the candidate with pass rate, cost per run and speed from the pilot tests; the owner accepts a change and the pilot table (F-155-T04) picks it up. |
| **Owner of the procedure** | NERV only: `docs/agents/models-review.md`. |
| **Result document** | `docs/reviews/models/<YYYY-MM-DD>.md` in NERV. |
| **In Summary** | A row under "Solution-wide checks" (Summary v2 already names it), plain name "Find better models: a cheaper or better model for a role, measured first", with To check, Accepted or Declined per proposal. |

## Other candidates

| Candidate | Yes or no | Why |
|---|---|---|
| Dependency updates | No, as a review | Already covered: the CI dependency audit and Dependabot (Harness F-106) and the coordinator's dependency-currency activity. The improvements review reads their release notes. |
| Security alerts | No, as a review | Already an activity: the coordinator's live index reads GitHub's alerts for each repository (security alerts, CI health). |
| Cost per month | Yes, as an activity, NERV only | No review reads the month's model and cloud spend today; the work-usage ledger has the numbers. Proposed as a `project_health` activity, not a review: a figure against a limit the owner sets, with no proposals. |

## Every periodic procedure, shared or project-only

Read from each project's procedure index (`docs/agents/procedures.md`, identical in every project), its AGENTS.md project lines and `.harness.json`, on 2026-12-06. "Per project" runs in each repository; "once per solution" runs in one place for all.

| Procedure | Where it is defined | Runs |
|---|---|---|
| Audit (7 days) | Harness template | Per project |
| Maintenance review | Harness template | Per project |
| Token review (30 days) | Harness template | Per project |
| Architecture review (30 days) | Harness template | Per project |
| Skills review (30 days) | Harness template | Per project |
| Rule consolidation and behaviour checks | Harness template | Per project (runs by judgement, for real rule changes) |
| Coverage, estimate calibration, work usage, backlog freshness | Harness template, read by Coordinator | Per project |
| CI health, flaky tests, security alerts, dependency currency, housekeeping, owner queue | Coordinator (`project_health` activities) | Per project, read once per solution |
| Improvements from outside (proposed) | Harness template | Per project |
| Suitable models (proposed) | NERV | Once per solution |
| Cost per month (proposed activity) | NERV | Once per solution |
| Gauntlet pack runs (Italian cases included) | NERV (`evaluations` in `.harness.json`), packs in Gauntlet | Once per solution, in NERV |
| Night-run review: what the night queue did | NERV (Workshop night lane) | Once per solution, in NERV |
| Device checks (phone, hardware) | Each project with a device, as owner checks | Per project (NERV, Grover, FPVBuddy) |
| Template release and reconcile | Harness | Release in Harness; reconcile per project |
| Cross-project audit and gap review | Coordinator | Once per solution |
| Live-index health (snapshot age, every 5 minutes) | Coordinator | Once per solution |
| Bricks consumer checks (each consumer's adoption note per release) | Bricks | Per Bricks release, for each consumer |

## Not decided here

The owner's yes or no per review and per candidate (F-180-T02); each yes becomes build steps in the owning repository (Harness for the improvements review, NERV for the models review and cost activity, Coordinator for their `project_health` fields).
