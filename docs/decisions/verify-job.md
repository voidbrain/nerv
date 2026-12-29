# A verify job run by the queue supervisor

**Status: proposed, 2026-12-18 (F-240-T01).** Design note only; the supervisor hook is F-240-T02, the queues' own closing batches F-240-T03 (first planned as a nightly run), the measure F-240-T04.

## Problem

284 steps sit `implemented`, awaiting verification, and nothing verifies them without a person starting a sweep. The closing sweep (`src/queue-sweep.ts`) covers only its own batch; B-202-T01 was a one-off over 48 steps; B-445-T02 only stops a queue redoing work that already exists. Unverified prerequisites now hold queue steps back (B-449: F-185-T35, B-441-T06 and F-017-T22 waited all morning on a dependency that was implemented, not closed).

## Decision

Add a **verify** job kind. It is a short, read-mostly job the queue supervisor starts, not a coding job: it takes a list of `implemented` steps, gathers evidence for each, and ends each in exactly one of three outcomes. It never closes on a guess and never decides for the owner.

### The three outcomes

1. **Closed with evidence.** The PR is merged, CI on the commit that reached `main` is green on its first attempt, the acceptance lines are met (by a committed test CI ran, or a command the job ran and recorded), the flake history is checked (no rerun, no open flake record against it) and the live wiring is checked (a new export has a non-test caller; a change meant for the running service is reachable from it). The step's acceptance gets a dated line naming that evidence, and the PR that carries it.
2. **Needs the owner.** The acceptance names a phone, visual, hardware or taste check, or the category is `owner-check`, `hardware`, `purchase` or `night-run`. The job opens an owner step with copy-paste instructions: the exact commands or chat text to paste and the result to expect. Anything an agent can run itself (browser automation, the CLI, logs, the dev stack) is run by the job and recorded, not handed to the owner.
3. **Unprovable, stays open.** Evidence is unreadable, the PR is open or has no number, CI is running, failed or was rerun, or the work is not wired. The step stays `implemented` with a dated reason in its acceptance. The next verify run reads that reason and retries only when something it names has changed.

A merge alone never closes a step: a merge is not verification, and a green CI run proves only the checks it ran.

## What it reuses

All of it is in `src/queue-sweep.ts`; the verify job calls it, it does not copy it.

- `readSweepEvidence`: task file on `main`, PR state and merge commit, CI runs on that commit, through `gh`. It only needs a batch-shaped list of steps, so a train's or the backlog's `implemented` steps are passed as one.
- `sweepProposal`: the pure verdict (`close` or `keep` with a reason), including the answered-owner-question rule. It is the evidence rule for outcomes 1 and 3.
- `SWEEP_KEEP_CATEGORIES`, `SWEEP_CHECK_WORDS`, `checkWordsIn`: the rule that routes outcome 2.
- `sweepProposalText`: the printed proposal, reused as the job's report.

New code is limited to what the sweep lacks: the checks for flake history and live wiring (the sweep reads reruns on the merge commit only), the owner-step writer for outcome 2, and the supervisor wiring (`src/queue-supervisor.ts`: a train landed, and the nightly window next to the existing worktree sweep).

## Relation to other records

- **B-202**: the one-off that proved the rules by hand (T01, 48 steps, closed 2026-12-10, "implemented means waiting on something named, not forgotten"). The verify job is that sweep made repeatable; its three outcomes are B-202-T01's acceptance wording.
- **B-445-T02**: before a freeze, a step whose work already exists on `main` is frozen as a short verify-and-close check. That check is this job kind: B-445-T02 chooses *which* steps are frozen as verify; F-240 supplies what the verify does and who starts it outside a freeze. They should share one implementation.
- **B-449**: an open step whose dependency is `implemented` and in no current batch idles the queue silently. The verify job removes the common cause (the dependency gets closed or gets a dated reason). B-449 still owns showing cause `prerequisite` while the wait lasts; verify does not replace that.

## Alternatives not taken

- *Extend the closing sweep to the whole backlog.* It stays a batch step run by the batch's agent; the backlog-wide run needs its own trigger and limit (about 30 steps a night, F-240-T03).
- *Close on merge plus green CI.* Rejected: it is the failure the verify-before-closing rule exists to stop.

## Reconsider when

The owner wants a different limit per night or train, outcome 2 produces owner steps faster than they are answered, or the supervisor cannot start a job kind that is not a coding job.

## Changed 2026-12-29: the queues close, instead of a nightly run

The owner asked that every queue has a closing step, for steps whoever built them. Each queue now closes up to 3 built steps after a batch of its own work, and up to 10 when none of its own work can start (F-240-T03). A fresh job checks each step and closes it in a records-only pull request, with the brief of B-445-T02. The nightly run with its own cap and quiet hours is not built.
