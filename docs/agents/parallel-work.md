# Parallel work and model assignment

This optional workflow is adopted with `workItems.enabled` in `.harness.json`. It coordinates cooperating authorized agents; it is not a sandbox, identity provider, permission grant or guarantee of conflict-free merges. Read all applicable project rules before starting.

Moved to [shared claims](claims.md): "Shared claims".

## Records, tasks and source ownership

Moved to [records and tasks](parallel-work-tasks.md): "Records, tasks and source ownership" (F-148).

## Free the lane's disk

Every worktree holds its own install ([landing queue](parallel-work-landing.md)) and often build output beside it. An agent removes its worktree's installs and build output (`node_modules`, `dist`, `.angular/cache` and the like) once its work is committed and pushed, and removes the worktree itself once its branch is merged (the lander does that for the PRs it lands). A fix after review reinstalls with `npm run deps:install`. The primary checkout and a worktree another session is using keep theirs. `node tools/left-processes.mjs` names what still runs there.

`npm run worktree:sweep` (`tools/worktree-sweep.mjs`, F-147-T02) lists every worktree of the repository with the size of its installs and build output and says what it would do, or why it keeps it; with `-- --apply` it frees them in each worktree that is clean, pushed, idle for 30 minutes (`--idle N`; since HEAD last moved there or an install changed) and no process uses (its working folder or an open file is inside), and removes a worktree whose branch is merged (with commits of its own, all on the default branch, also when origin no longer has the branch because the lander deleted it, B-210; a cherry-pick and a rebase that picked commits count while the branch still has them; commits from before the branch was renamed or created anew do not count; a worktree that only checked a landed branch out, with no commit of its branch made there, stays, to remove by hand; so does one with a change hidden by `git update-index`, or whose own log alone names a commit made there with HEAD detached, which the lander keeps too (B-224); a worktree holding ignored files that no build, test run or install writes again, such as `.local/` or `.env`, stays (`.harness/review-outcomes.json` only while it holds an outcome the committed reviews lack); never a detached worktree, except a coding job's, B-200: a job runner's `<repo>.worktrees/job-<id>` on branch `coding/<id>` whose branch has a commit the job made itself (the worktree's or the branch's reflog shows it), all its commits on the default branch, and which the job runner's database does not show running, interrupted or able to resume (its last run failed or timed out in the last 8 days, or a queue job failed with a `reset_at` stopped at a usage limit and resumes: pending until a day past that time, the job runner's resume window), when `worktreeSweep.jobsDatabase` in `.harness.json` names it (a SQLite file, opened read only, with tables `queue_jobs(job_id, state[, reset_at])` and `eva_jobs(id, state, started)`, a job's runs `coding-<id>` and `coding-<id>-c|p|r<4 hex>`; run states completed, cancelled, not_started and reconciled are final; a leading `~/` is the home folder, a relative path is from the repository; set but unreadable, every job worktree stays; unset, the commits alone decide, so a job that never committed stays and can resume); a finished job without a commit goes after two days (F-173)). It never touches the primary checkout, a locked, dirty or unpushed worktree, one a process uses or another links to (B-235), and checks again just before it acts. It sees no link from outside the repository's worktrees: `git worktree lock` keeps what such a link needs.

The install (`npm run deps:install`) refuses to start below `disk.minFreeGB` of free disk (`.harness.json`, default 10 GB), and a project runs `node tools/worktree-sweep.mjs --check-disk` before other heavy work; `check:freshness` lists the other worktrees holding installs (F-147-T03).

The lane or lander that closes a queue batch ([queues and handover](parallel-work-queues.md), "Batches") then runs `node tools/worktree-sweep.mjs --apply` in each repository the batch touched, and a nightly run does the same in every repository of the solution, one after another. This is the first of two bounded exceptions to "deleting what it did not create" (AGENTS.md): the sweep may remove a worktree another session created, only under the conditions above. The second (F-151-T03): on a Mac the sweep, never an agent by hand on this rule, may remove leftovers of our own tools from the user's temporary folder: only those on its fixed list (the tool's header; Chrome's are off until `.harness.json` turns them on), unchanged for 24 hours, unused and holding only what their entry allows.

## One stash for all worktrees

All worktrees of a repository share one `git stash`: its newest entry may be another agent's work. Commit on your own branch instead. The guard refuses a stash without a name, and a pop, apply or drop of the newest entry.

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
