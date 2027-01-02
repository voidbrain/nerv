# Forecast: model, speed, owner sessions, baseline (F-170-T01)

Status: **decided** (owner 2026-12-07, F-170-T08). Builds F-170-T02 (forecast and timeline), F-170-T03 (owner sessions and night slots) and F-170-T04 (baseline and plan versus actual).

## Question

Turn the queue, the estimates and the measured speed into dates the owner can trust and adjust: what lands when, when the owner's own steps are needed, and how the plan compared with what happened. The work is closer to waterfall than sprints (owner 2026-12-03, comparing Linear, Jira, GitHub Projects and Gantt planners).

## Inputs (all already served or recorded)

| Input | Source | Notes |
|---|---|---|
| Queue order | the coordinator's placement (work_graph `placement`, B-209) | the same order the Workshop numbers by; a positions draft (F-164-T41) is not forecast until committed |
| Estimates | each step's `effort.agentHours` / `ownerHours` | an unestimated step is shown as unknown, never as zero (as the runway does) |
| Working time | a closed step's `actualAgentHours` (the jobs' own time) against its first estimate, which coordinator `work_graph` serves as `firstHours` (coordinator:B-053-T02, F-258-T10) | the median and 80th-percentile ratios, with how many samples stand behind them; an estimated step never counts under 0.05 h (three minutes); hours that already come from closed steps (`hoursFrom` `samples`) are not corrected again. The hours left use this figure only; the queues' batches and nights do not (next row) |
| Batches and nights | the hours a step was planned with: `hoursRecount.before` when its hours were counted anew (coordinator:B-053-T03), else its hours left | new, smaller hours put no more jobs in a batch, and a step a queue set aside stays aside: its hours before stand in its skip mark (F-258-T10) |
| New way of counting | the first recount among the open steps | the Summary and the Timeline say once from which day, the hours now and the hours before of the same open work, and that the difference is not finished work |
| New hours each week | `tools/estimate-weekly.mjs`, which NERV starts on Monday (`src/estimator.ts`) | plain code; a pull request for each project without a doubt. A doubt keeps all of a project's new hours back: a live index without the hours before, fewer than 5 samples, no new hours written there before (read from what a write leaves in the project), a step above its planned hours, more than a quarter of the hours left changing, or last week's pull request still open (`src/hours-doubts.ts`). Steps in work (a run without an end, a live claim, an open pull request) keep their hours until a later week. `autoEstimate` false in config.json: proposed only; it is read again before each project, push and pull request, and while it is off nothing lands one already open by itself; a person may still land an approved one by hand. A clone more than a day old, or a run that was cut off, is not a run in order (F-258-T10) |
| Dependencies | work_graph `dependsOn`, cross-repository included | a step starts no earlier than its last prerequisite lands; a prerequisite placed after it takes its place in the queue (B-282) |
| Measured speed | coordinator `work_stats` (calendar hours per agent hour, per repository) and steps' `actualAgentHours` | default; the owner may override it per queue |
| Wait to land | the landing time below, of the step's own repository | kept apart from the work (`wait` on a forecast item): every landing date and the start of what depends on the step add it (`landsAt`, `landsHigh`; the end of the work itself is `workEnd`, which no page shows), no batch and no hours left do (F-258-T10) |
| Too few samples | fewer than five measured steps (`tooFew` on the forecast) | no landing date and no start day is shown anywhere (`startDays`, F-258-T13): its place says how many of the five there are; no baseline is saved and the Timeline draws no bar for an open step (F-258-T10) |
| Landing time | coordinator `trend_stats` (F-043-T01): the median of every repository's weekly `leadHours`, PR open to merge, over its default 12 weeks (F-170-T24); F-170-T31: each repository its own median once it has 4 weeks of merges, else the all-repositories one | added after every 10 steps of a queue (one batch) before its next step starts, the longest of the repositories its steps belong to (F-170-T31); the basis line names each repository's figure and which use all repositories, or says it is not served and not counted (no `nerv tools grant coordinator/trend_stats`) |
| Capacity per provider | the usage snapshots behind the header's usage bar (F-170-T06, project-harness:F-048): % used, reset time, window | local models have no allowance, only a speed |
| Owner availability | settings (F-170-T03): session days and length | typed by the owner |

## Model options

**A. Single-queue serial schedule.** Walk the queue in order; each step takes `agentHours × speed` from the moment its prerequisites land and the agent is free. Simple and explainable; ignores parallel agents and allowances.

**B. Queues × providers list scheduling (recommended).** N agent slots (default 1–2, economy mode); each slot belongs to a provider with its own speed (% of allowance per agent hour and calendar hours per agent hour, both measured, owner override) and allowance (what is left in each window, reset time). Walk the queue in order; give each ready step to the slot that can finish it first without exceeding its provider's allowance before the reset; a provider out of allowance waits for its reset (the timeline marks it). Owner steps are not scheduled on slots: they wait for the next owner session (below). Night slots on or off decide whether slots run between the owner's evening and morning. Dependencies, owner steps and the landing queue (two PRs in CI at a time) bound the gain from more slots.

**C. Monte Carlo.** Sample each step's duration from the measured ratio of actual to estimate (calibration history) and run B many times; show the 50 % and 90 % dates. Best uncertainty, heavier to explain and compute.

### Recommendation

**B, with a range from the calibration spread** rather than full Monte Carlo: compute B once with the median actual/estimate ratio and once with the 80th-percentile ratio (from `work-items calibrate`), and show each landing as a range "8–11 Dec". Move to C only if the ranges prove misleading (F-170-T05, the owner's week of use, says so).

## Owner check sessions

Owner steps (checks, decisions, purchases, hardware) gather into **sessions**: the owner sets the days and the length (default: one 30-minute session per day, evening). Every owner step that is ready by a session's start and fits its remaining minutes goes into it, most urgent first (critical path, then least slack, the Your turn order); the rest spill to the next session. A session shows on the timeline as one bar with its steps; a step waiting on it starts after the session. Option: weekly batching (sessions only on chosen days) for steps with slack beyond a week.

## Baseline

A baseline is a saved copy of the forecast (each step's planned start, landing and hours) taken **when the owner approves a plan**: committing a reorder or positions PR, adopting a feature plan, or pressing "Save baseline". Kept in NERV's SQLite (operational state, not git), newest first; at most one per day kept automatically. Plan versus actual (F-170-T04) compares the chosen baseline with actual landings (merged PR dates) and actual hours, per step and per record, and shows the drift.

## Settings (owner 2026-12-03, "record all, dont move")

Agents in parallel (default 1–2); speed multiplier per agent or queue (measured by default, owner override); night slots on or off; provider order (which provider takes work first, for example "Claude, then Antigravity, then local"); owner session days and length. Each setting shows its measured default beside the override.

## Uncertainty and honesty

Every date is a range; a step with no estimate makes everything it could move "at least", on any queue (B-636); a provider with no usage snapshot is shown "allowance unknown", never as unlimited; the forecast states its inputs' age.

## Owner decisions (2026-12-07, F-170-T08)

1. **Model B** — Queues × providers list scheduling with date ranges (calibration spread).
2. **Default owner session** — 30-minute evening session, with **weekly batching enabled** for steps with slack beyond a week.
3. **Automatic baseline** — Saved automatically on each committed reorder (plus manual Save baseline).
