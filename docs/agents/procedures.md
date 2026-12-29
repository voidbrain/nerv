# Procedure discovery index

This index links authoritative procedures; it does not duplicate or replace them. AGENTS and its safety/permission rules load first. Read every applicable procedure before its task; a short index never defers requirements. Project area notes and style guidance remain binding. Links are discovery aids, not proof of performed work.

| Trigger | Authority | Expected output/evidence |
|---|---|---|
| Session start | AGENTS.md; harness freshness | Actual main/CI, selected integrations/context, current blockers |
| Open, update or merge a PR | [Pull requests](pull-requests.md) | PR against main, CI and review evidence cited in the record |
| Change a backlog record, step or the queue | [Backlog rules index](../BACKLOG-RULES.md): one file per trigger | The record or step updated as that file says; `check:backlog` and `check:work` clean |
| Update, close or sequence records | [Backlog rules](../BACKLOG-RULES.md) | Owned records, dated acceptance, dependencies and regenerated views |
| Switch independent tasks or compact/handoff context | [Task context](task-context.md) | Persisted task state, verified host capability and honest transition/usage limits |
| Adopt task sources, parallel ownership or model profiles | [Parallel work](parallel-work.md) | Explicit tasks/resources, shared claim evidence and reviewed model suitability |
| Land PRs | [Landing queue](parallel-work-landing.md) | Ready PRs landed in merge trains; a failed or conflicting PR back to its owner |
| Write or migrate record sources and task files | [Records and tasks](parallel-work-tasks.md) | Record and task sources the views are built from; `check:work` clean |
| Fill or run a queue or batch, or hand over a task | [Queues and handover](parallel-work-queues.md) | A closed batch, its queue file and a handover the next session can resume |
| Reconsider design, assumptions or alternatives | [Architecture reassessment](architecture-review.md) | Revision-scoped review, retained/superseded decisions and owned findings |
| Run a full/scoped audit | [Audit procedure](audit.md), [audit outputs](audit-outputs.md) | Dated report/scope manifest across the named areas, exclusions and findings |
| Change a source with derived outputs | [Change impact](change-impact.md) | Regenerated affected outputs or an owned justified deferral |
| Select local/CI verification | [Verification selection](verification.md), [groups level](verification-groups.md) | Affected checks and actual evidence; full checks when required |
| Change tests/coverage | [Coverage guide](coverage-guide.md) | Meaningful assertion/coverage scope, separate browser/device limits |
| Run a periodic procedure, or add one | [Maintenance guidance](maintenance.md), periodic reviews: each is declared in `reviews.<name>` (days, dir, doc) | A dated report under its dir; `check:freshness` reports it due |
| Reconcile the harness or review governing rules | [Maintenance guidance](maintenance.md), [rule review](rule-review.md) | Requirement-preserving review, measurements and tested outcomes |
| Run the agent-behaviour checks or measure a rule change | [Behaviour checks](behaviour-checks.md) | Per-scenario before/after counts; held-out drops and new failures as records |
| Set up/change stack or use MCP | [MCP guidance](mcp.md) | Useful capabilities, actual connection state and authorized setup |
| Coordinate repositories | [Solution profile](solution-profile.md) | One-way ownership/dependencies and source-revision-qualified evidence |
| Add/use a shared skill | [Skill guidance](skills.md) | Reviewed source, permissions, limits and actual host discovery |
| Search for, recommend or run a new skill | [Skill discovery](skills-discovery.md) | OWASP AST10 checklist record, unreviewed label when source cannot be inspected |

Projects extend their AGENTS procedure table/area notes with project-specific commands and guides, linking this index rather than creating competing copies of its procedures. Architecture describes current/intended boundaries; decisions own rationale/alternatives; `docs/areas.json` owns planning by area; backlog/task sources own executable work/status; acceptance and audit reports own dated evidence. Validators check declared structure, not the truth of free text, architectural merit or model competence.
