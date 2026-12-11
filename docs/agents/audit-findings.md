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

A finding table records classification, affected area/location, evidence/reproduction, impact/confidence, recommendation/next diagnostic and owning backlog ID (or report-only rationale). An optional `Reference` column may cite an OpenCRE CRE ID or a version-pinned standard ID (for example `v1.01-C9.4.3`); never use an unpinned standard name or ID. A reference supplies context, not evidence of compliance. Every actionable unresolved finding is tracked before the audit ends; reuse IDs, keep repository ownership and explicit human decisions. Accepted feature proposals enter the backlog with checks; unaccepted options remain open entries of a ` ```proposals ` block, or a decision record names the required choice. Prioritize value/risk over feature count or line-count reduction.

Perform authorized feasible fixes with tests and record them; substantial refactors or feature additions follow their recorded scope/authorization. Close the audit outcome when its required review/report/tracking is complete, without closing product defects or unavailable human/device checks it discovered. End with remaining risks and next actions. No audit promises that all bugs, dead code or opportunities have been found.
