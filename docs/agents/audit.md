# Periodic audit procedure

An audit reviews evidence and records findings; it is not a guarantee of no defects. This procedure applies to the template and adopted projects, with repository-owned acceptance. Read all applicable rules first. Audits never weaken starting rules or create a master release dependency on consumers.

## In short

Produce a dated report and scope manifest with baseline, checked/not-applicable/blocked results, evidence, limits and findings. Full audits cover all eight areas; scope narrow reviews honestly. Separate confirmed bugs, incomplete agreed work, hypotheses, context and value-based improvement proposals. Track actionable unresolved work under owning IDs, preserving uncertainty and authorization. A fresh maintenance receipt or passing CI is not a completed product audit.

## Triggers and scope

At session start and CI, run freshness plus `node tools/check-audits.mjs`. The default interval is 7 days (`audit.days`, else freshness.auditDays). The daily read-only workflow reports between sessions; no agent performs repairs while no execution host is running.

A full audit is due when area coverage is missing/stale, explicitly requested, or a significant architecture/profile/security/dependency change makes previous evidence insufficient. A scoped review of a narrow change never resets unrelated areas; when to audit besides, restarts and reused evidence: [audit outputs](audit-outputs.md), "When an audit is due".

Pin the actual baseline commit; inspect current code before deciding a finding exists; do not silently expand scope to another repository ([audit outputs](audit-outputs.md), "Baseline and area results", has the rest).

## Required areas

| Area ID | Required inspection |
|---|---|
| code | Bugs, incomplete paths/stubs/TODOs, UI drawn again instead of the part the style guide's UI families names, dead or unreachable code, unused exports/dependencies, error handling, resource cleanup and compatibility. Confirm dynamic/framework uses before removing apparently unused code. Code written twice: one concept (a type, a rule, a state word, a component) defined in more than one module, or a block repeated, and code in a domain another repository owns (the solution's domain map). Across repositories: [audit outputs](audit-outputs.md), "When an audit is due". |
| logic | Requirements versus behavior; invariants, boundaries, invalid input, state transitions, save/import/undo, coordinates/data contracts and interactions between modules. Trace representative end-to-end paths, not only isolated helpers. |
| tests | Assertion quality, regression tests, missing branches/workflows, skipped/flaky checks, meaningful coverage and static/security results. Unit, browser, visual and real-device evidence are distinct. |
| documentation | README, architecture/area notes, commands, guides/clips, examples, generated outputs and design/art/style guidance versus actual behavior. Regenerating text is not rerecording media. Checked only with a README result; without it the README stands under limits, or the area is blocked ([audit outputs](audit-outputs.md), "README result"). |
| harness | Rule conflicts/duplication, copied/forked/adapted drift, ownership, authorization, tool behavior, impact/coupling maps, measurement/review evidence and justified rule/tool/skill improvements. |
| security | Privacy/secrets/metadata, trust boundaries, input validation, permission handling and supply-chain/external access. Record required live checks not performed; a metadata check is not a security audit. |
| delivery | Build/CI/deploy/release status, reproducibility, runtime/dependency versions and external services/data. Check actual runs and skipped jobs; merge is not release. |
| backlog | Findings, ownership, evidence, states, next actions, dependencies, human requirements, estimates and closable work. Never duplicate an existing ID for the same behavior. Open steps that overlap, supersede or contradict each other ([backlog review](../backlog/review.md), "Overlapping plans"). |

Every full report covers all eight; scoped reports declare their subset. Each area is checked, not-applicable with a reason, or blocked with a named dependency; blocked never counts as freshly completed ([audit outputs](audit-outputs.md), "Baseline and area results").

## Dated outputs

Moved to [audit outputs](audit-outputs.md): "Dated outputs" (F-133).
