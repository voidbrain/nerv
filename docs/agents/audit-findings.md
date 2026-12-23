# Audit findings

Read before you record audit findings or improvement proposals.

## Findings and improvement proposals

| Classification | Treatment |
|---|---|
| Confirmed defect | Evidence and reproducible trigger; update/reopen the owning bug with severity/risk, next action and acceptance checks. |
| Missing/incomplete agreed behavior | Link the requirement and actual gap; update the owning feature/bug rather than calling a stub implemented. |
| Clue or hypothesis | Record the observation, uncertainty and diagnostic that would confirm/refute it. Actionable investigations enter Investigate; do not label speculation a confirmed bug. |
| Annotation/context | Preserve useful constraints, reasoning and limitations in the dated report or authoritative area notes. No invented task for every observation. |
| Improvement/refactor/rethink proposal | State expected user/engineering value, evidence, cost/effort, risk, alternatives, dependencies and an observable success criterion. A suggestion is not an accepted feature or authorization to rewrite working code. Write each proposal the owner decides as an entry of the report's ` ```proposals ` block ([records](../backlog/records.md), "Proposals"), status `open`, its value, cost and success criterion in `detail`. |
| Repeated friction | Consider a consolidated rule, reusable tool or skill only when it addresses the cause. Record the proposal/implementation and its owning evidence; no autonomous policy self-authorization. |

A finding table records classification, affected area/location, evidence/reproduction, impact/confidence, recommendation/next diagnostic and owning backlog ID (or report-only rationale). The optional `Reference` column: [audit outputs](audit-outputs.md), "Closing an audit". Every actionable unresolved finding is tracked before the audit ends; reuse IDs, keep repository ownership and explicit human decisions. Accepted feature proposals enter the backlog with checks; unaccepted options remain open entries of a ` ```proposals ` block, or a decision record names the required choice. Prioritize value/risk over feature count or line-count reduction.

Closing an audit: [audit outputs](audit-outputs.md), "Closing an audit".
