# Parallel work and model assignment

This optional workflow is adopted with `workItems.enabled` in `.harness.json`. Existing projects need no record migration until they opt in. It coordinates cooperating authorized agents; it is not a sandbox, identity provider, permission grant or guarantee of conflict-free merges. Read all applicable project rules before starting.

Moved to [shared claims](claims.md): "Shared claims".

## Records, tasks and source ownership

Moved to [records and tasks](parallel-work-tasks.md): "Records, tasks and source ownership" (F-148).

## Free the lane's disk

Every worktree holds its own install (one `node_modules` per worktree: [landing queue](parallel-work-landing.md)) and often build output beside it. On 2026-12-15 about twenty idle lanes, 0.4–1.5 GB each, filled a 926 GB disk and stopped every agent mid-commit (F-147). So an agent removes its worktree's installs and build output (`node_modules`, `dist`, `.angular/cache` and the like) once its work is committed and pushed, and removes the worktree itself once its branch is merged (the lander does that for the PRs it lands). A fix after review reinstalls with `npm run deps:install`, quick from the npm cache. The primary checkout and a worktree another session is using keep theirs.

`npm run worktree:sweep` (`tools/worktree-sweep.mjs`, F-147-T02) lists every worktree of the repository with the size of its installs and build output and says what it would do; with `-- --apply` it frees them in each worktree that is clean, pushed, idle for 30 minutes (`--idle N`) and no process uses (its working folder or an open file is inside), and removes a worktree whose branch is merged (on origin, with commits of its own, all on the default branch; never a detached worktree). It never touches the primary checkout, a locked, dirty or unpushed worktree, or one a process uses, and checks the processes again just before it acts.

The install (`npm run deps:install`) refuses to start below `disk.minFreeGB` of free disk (`.harness.json`, default 10 GB), and a project runs `node tools/worktree-sweep.mjs --check-disk` before other heavy work (full tests, browser runs, builds); `check:freshness` lists the other worktrees holding installs (the sweep gives their sizes) (F-147-T03).

The lane or lander that closes a queue batch ([queues and handover](parallel-work-queues.md), "Batches") then runs `node tools/worktree-sweep.mjs --apply` in each repository the batch touched, and a nightly run does the same in every repository of the solution, one checkout after another (the [solution profile](solution-profile.md) lists them); the sweep's own rules decide what it frees or removes (F-151). This is the one bounded exception to "deleting what it did not create" (AGENTS.md): the sweep may remove worktrees other sessions created, only one that is clean, pushed, idle, unused and merged with commits of its own, never the primary checkout or a detached worktree.

## Landing queue

Moved to [landing queue](parallel-work-landing.md): "Landing queue" (F-133).

## Batches

Moved to [queues and handover](parallel-work-queues.md): "Batches" (F-133).

## Where a queue lives

Moved to [queues and handover](parallel-work-queues.md): "Where a queue lives" (F-133).

## Handover

Moved to [queues and handover](parallel-work-queues.md): "Handover" (F-133).

## Model suitability and delegation

A model, pilot, host and execution permission are separate choices. Required capabilities and evaluation evidence are more useful than parameter-count minimums or permanent provider rankings. Every model follows the same task, privacy, test and review requirements. Never grant a local/cheap model broader permissions to compensate for weak tool use.

The configured profiles JSON has `version: 1` and a `profiles` array. Each profile has `id`, exact `model` description, `status` (`candidate` or `qualified`), `capabilities` and `evidence` arrays. Record model/version, quantization, runtime, context/concurrency budget, hardware and evaluation date/scope in its evidence; never store credentials or private prompts. Candidate means unmeasured/unqualified, not a minimal capable model. Qualified requires actual reviewed evidence for the named capabilities; schema validation cannot certify its quality. Reevaluate after material model/runtime/context changes.

`acquire --profile PROFILE` rejects unqualified profiles or missing task capabilities. Omitting the option claims work without assigning a model; it does not choose one automatically. A suggested profile is advisory, never a measured pass or execution request. Model/host adapters and command runners remain project-owned; this tool runs none. Keep task context bounded, inspect the diff and run meaningful acceptance. Escalate ambiguity, repeated failures, tool misuse, context loss or higher-risk changes to an appropriate reviewer/model within existing privacy authorization. A larger model is not automatically a better reviewer, and a fallback never silently sends local-only content to a cloud service.

Upfront feature plans (optional): [parallel-work-plans.md](parallel-work-plans.md).
