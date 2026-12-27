# Queues and handover

Read before you fill or run a queue or batch, or hand over a task. Moved from [parallel work](parallel-work.md) unchanged (F-133).

## Batches

- **Closed batches of ~10 steps.** An agent queue works in closed batches of about 10 steps, taken from the solution order (the coordinator's `work_graph` order, shown in the Workshop). Skip the steps another running batch holds and the steps that depend on them, and prefer steps that touch different files.
- **One PR per batch.** A queue batch opens one branch and one PR per repository it touches, opened when the batch ends or stops, with each step in its own commits and the PR named in each step's `prs`; per-step PRs multiply CI runs and view conflicts. Records-only changes travel the same way: a batch's records ride in its one PR, and a session's records-only PRs land in trains. Records are never held back in a container branch to batch them: a record must reach the live views while it still matters (a new step, an owner decision), and a records-only PR's CI is short.
- **Frozen at start.** A batch is frozen when it starts; new work goes to the next batch. A second or third agent gets the next ~10 steps; the whole list is not split up front.
- **Closing sweep.** Each batch ends with a closing sweep: one records-only PR per repository that closes the batch's steps whose acceptance is automated and whose PR merged on green CI, citing the PR and the CI run. It lists the steps kept `implemented`, with the reason (a live, visual, device or owner check). Closing sweeps and verify sweeps also close a record, whoever created it, once every one of its steps is closed and the record's Check row is met, citing the steps' evidence in the record; a record whose Check needs the owner, a device or a live check stays open, with that reason.
- A sweep that closes or archives records also runs `node --test test/threat-map.test.mjs` before its PR: #1920 archived B-376 while the threat map still cited it, and main was red for about 5 hours (fixed by #1926). <!-- project: B-445-T03; the template change comes first, then reconcile -->
- **Clean up.** Remove the batch's worktrees and merged branches, local and remote, only those the batch created. Exception: the worktree sweep ([parallel work](parallel-work.md), "Free the lane's disk") may also remove worktrees other sessions created, only under its own safety rules: clean, pushed, idle, unused, merged with commits of its own, never the primary checkout or a detached worktree other than a finished coding job's.
- **Report.** Report per step: its PR and status, the follow-ups, changed test expectations and owner questions.

## Where a queue lives

- A project names where its agent queues live in a project line. Which steps a queue holds is a plan: it lives in git (the solution order or the project's order file) and changes by PR. Progress (running, done, questions) is operational state, kept by a tool. Who holds a step is the claims branch.
- Queue data is JSON or a tool's store; prose (the handover note, the report) is Markdown. A queue links each repository's AGENTS.md and copies none of its rules.

## Handover

- **Batch boundary only.** A queue moves to another agent only at a batch boundary, once the outgoing agent's batch has its closing sweep, clean-up and report done.
- **Handover note.** The outgoing agent writes a handover note in the queue file listing:
  - the repositories handed over;
  - its open PRs and worktrees, if any, with their state;
  - steps blocked, with what they wait on;
  - the owner questions still open;
  - the next batch, taken from the solution order;
  - anything the incoming agent must leave untouched (for example a live service install folder, the owner's tokens or a primary checkout).
- **Repository rules win.** The incoming agent reads each repository's `AGENTS.md` and session-start procedure before its first task there; those rules win over the queue file's general rules.
- **Confirm takeover.** The incoming agent confirms the takeover in the queue file before starting.
- **One agent per queue.** One agent runs a queue at a time; two agents do not work on the same repository's batch.
