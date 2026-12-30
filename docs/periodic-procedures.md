# Periodic procedures (shared and project-only)

Permanent reference of every periodic review, automated health check, and recurring maintenance procedure across the NERV solution. Decisions that established the two newest reviews live in [More periodic reviews](decisions/more-reviews.md).

**"Per project"** runs independently in each repository. **"Once per solution"** runs in one owning repository for all projects.

## Shared periodic reviews (Harness template)

| Procedure | Cadence | Where defined | Output / surface | Runs |
|---|---|---|---|---|
| Audit | 7 days | Harness (`docs/agents/audit.md`) | `docs/audits/<YYYY-MM-DD>-<scope>.md` + Summary table | Per project |
| Maintenance review | Periodic / on evidence | Harness (`docs/agents/maintenance.md`) | Maintenance evidence + Summary table | Per project |
| Token review | 30 days | Harness (`docs/agents/rule-review.md`, "Periodic token review") | `docs/reviews/token/<YYYY-MM-DD>.md` + Summary table | Per project |
| Architecture review | 30 days | Harness (`docs/agents/architecture-review.md`) | `docs/reviews/architecture/<YYYY-MM-DD>.md` + Summary table | Per project |
| Skills review | 30 days | Harness (`docs/agents/skills.md`) | `docs/reviews/skills/<YYYY-MM-DD>.md` + Summary table | Per project |
| Improvements from outside: the researcher | Built, switched off. Once on: each project every 30 days, one project a day | NERV ([who does what](design/F-256-who-does-what.md), "The researcher"; approved 2026-12-07, [decision](decisions/more-reviews.md)) | A dated note in NERV's database and the owner's inbox; whether it runs: Workshop, Summary, Roles | Per project, by NERV. It is also the outside half of the architecture review, whose jobs may not search the web |
| Rule consolidation & behaviour checks | By judgement (on rule changes) | Harness (`docs/agents/rule-review.md`, `docs/agents/behaviour-checks.md`) | Behaviour check ledger | Per project |
| Coverage, estimate calibration, work usage, backlog freshness | Continuous / session start | Harness, read by Coordinator | `project_health` + Summary | Per project |

## Coordinator solution-wide & automated activities

| Procedure | Cadence | Where defined | Output / surface | Runs |
|---|---|---|---|---|
| CI health, flaky tests, security alerts, dependency currency, housekeeping, owner queue | Continuous | Coordinator (`project_health` activities) | Summary table | Per project, read once per solution |
| Cross-project audit & gap review | Periodic | Coordinator (`docs/agents/solution-gaps.md` in its repository) | Summary Gap review table | Once per solution |
| Live-index health (snapshot age) | Every 5 minutes | Coordinator | Workshop header status | Once per solution |

## NERV & project-only procedures

| Procedure | Cadence | Where defined | Output / surface | Runs |
|---|---|---|---|---|
| [Suitable models review](agents/models-review.md) | 30 days | NERV (`docs/agents/models-review.md`) | `docs/reviews/models/<YYYY-MM-DD>.md` + Summary Solution-wide checks | Once per solution |
| Cost per month activity | Monthly | NERV (`project_health` activity, work-usage ledger) | Summary spend figure vs owner limit | Once per solution |
| Gauntlet pack runs (Italian cases included) | Per release / scheduled | NERV (`.harness.json` `evaluations`), packs in Gauntlet | Evaluation evidence + Summary | Once per solution, in NERV |
| Keeper of the machine (load, disk, age of the backups) | Every hour | NERV (`src/machine-keeper.ts`) | Health, "Load, disk, backups and restores" | Once per base |
| Updater (which version runs, against main) | Every hour | NERV (`src/updater-role.ts`, [Updates](guides/updates.md)) | Health, "Versions that run" | Once per solution |
| Restore drill | 30 days (`backup.drillDays`) | NERV (`src/restore-drill.ts`, [Backups](guides/backups.md)) | Health; `restore-drills.json` | Once per base; a copy off the machine by the owner |
| Night-run review (what the night queue did) | Daily / after night batch | NERV (Workshop night lane) | Workshop Summary / Today card | Once per solution, in NERV |
| Device checks (phone, hardware) | Per relevant change | Each project with hardware/devices (NERV, Grover, FPVBuddy) | Owner check steps | Per project |
| Template release & reconcile | Per harness release | Harness | Reconcile PRs per project | Release in Harness; reconcile per project |
| Bricks consumer checks | Per Bricks release | Bricks | Consumer adoption note per release | Per Bricks release, per consumer |
