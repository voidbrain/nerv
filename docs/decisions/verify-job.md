# A verify job kind run by the queue supervisor (F-240-T01)

Status: proposed, 2026-12-18. Design only; F-240-T02 (after each landed train) and F-240-T03 (nightly) build it.

## Problem

284 steps sit implemented, awaiting verification, and a person has to start every sweep. The closing sweep covers only its own batch; B-202-T01 was a one-off over 48 steps; B-445-T02 only stops a queue redoing work that already exists. Unverified prerequisites then block queue steps (B-449: F-185-T35, B-441-T06 and F-017-T22 waited a morning).

## The job kind

A `verify` job is a short, read-only job the queue supervisor starts like a coding job, but it never edits code and never opens a code PR. Its input is a list of implemented steps (a landed train's steps, or the oldest unverified ones). For each step it gathers the evidence and ends in exactly one of three outcomes.

| Outcome | When | What is written |
|---|---|---|
| **Closed with evidence** | The step's PR merged, CI on the commit that reached main is green on its first attempt, the acceptance is met by tests that CI ran, flake history is clean (no flake record open against it, no rerun) and the live wiring is checked (each new export has a non-test caller; the change is in the install folder when it must run there) | The step is closed with a dated line in its acceptance: PR, merge commit, CI run IDs, and what proved each acceptance line |
| **Needs the owner** | An acceptance line names a phone, visual, hardware or taste check, or the category is `owner-check`, `hardware`, `purchase` or `night-run` | An owner step with copy-paste instructions (exact commands or chat text, and the expected result); the step stays implemented and names that owner step |
| **Unprovable** | Evidence is missing or unreadable, CI failed or was rerun, no PR is named, the PR is not merged, or the live wiring is absent | The step stays implemented with a dated reason (what is missing, and what would settle it); it is never closed on a guess |

The three outcomes are the only ones. "A merge alone" is never evidence: a merge is not verification, a unit test is not a visual or device check, and a green run proves only the checks it ran (AGENTS.md, "Work tracking").

## Code it reuses

The verdict is `sweepProposal` in `src/queue-sweep.ts` (F-185-T13), a pure function over evidence, with `readSweepEvidence` reading the task file, the PR and the CI runs on the merge commit through `gh`. Its constants `SWEEP_KEEP_CATEGORIES` and `SWEEP_CHECK_WORDS` already define the "needs the owner" test; its keep reasons ("rerun, possible flake", "CI on main failed", "evidence unreadable") are the "unprovable" reasons. The verify job adds, in the same file, only what the sweep lacks:

- a step list that is not a batch (today `sweepProposal` takes a `QueueBatch`; the job wraps its steps in one);
- the flake-history and live-wiring checks, which the 2026-12-04 sweep of B-202-T01 did by hand;
- the third outcome as an owner step rather than a plain keep.

The supervisor (`src/queue-supervisor.ts`) starts the job from `queuePass`, as the nightly worktree sweep (B-440-T01) is started from its pass: after a train lands (T02) and from a nightly hour (T03). It reads only; the closure is written through the same path the closing sweep uses (`nerv queue N sweep done`), so the evidence lands in the record.

## Related work

- **B-202** (implemented means waiting on something named): B-202-T01 is the manual precedent. Its rules, "no step closed on a merge alone", a dated reason when kept, an owner step when a person must look, become the job's rules.
- **B-445-T02** (freeze a step whose work already exists as a short verify-and-close check): the same job kind. A step a merged PR or main commit names is frozen as a `verify` job, not a coding job; B-445-T02 chooses the kind at freeze time, F-240 runs it.
- **B-449** (queues idle on an implemented, unverified prerequisite): verification removes the cause. A `verify` job for a blocking prerequisite runs first, so the dependent step starts; until then B-449 shows the cause 'prerequisite' naming the step.

## Limits

- Up to about 30 steps a night (F-240-T03); a failed or unreadable `gh` read keeps the step, never closes it.
- No owner decision is made by the job: an unanswered owner question keeps the step open (the sweep already closes one only when the answer is recorded on it).
- Reconsider when the awaiting-verification count is not under 50 within 10 days of T03 landing (F-240-T04).
