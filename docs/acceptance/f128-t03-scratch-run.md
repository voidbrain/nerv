# F-128-T03: Split Coding Job on a Scratch Repository

Date: 2026-12-20  
Operator: Agent (Claude Code, job F-128-T03). Procedure as [F-084-T04](f084-scratch-repo-check.md); script: [f128-t03-scratch-run.ts](f128-t03-scratch-run.ts).

## Scope

Ran F-128-T01 admission and F-128-T02 step handoffs against a neutral scratch git repository (`main`, one `AGENTS.md`) in a temporary directory, with a stub agent runner that writes one file per session. No paid route, no live service.

## Command

`node docs/acceptance/f128-t03-scratch-run.ts` (from the repository root; the script clears `GIT_*` variables so the scratch repository is its own).

## Output (git warnings about `~/.config/git/ignore` omitted)

```
CHECK 1 refused: Coding route refused: 9 instruction tokens + 109 task tokens + 16,384 headroom need 16,502, but the route's context window holds 16,000 (a coding job needs at least 32,768).
CHECK 1 agent sessions started: 0
CHECK 2 status: completed sessions: 2
CHECK 2 persisted steps after reopen: [{"idx":0,"instruction":"Write step1.txt","state":"done","handoff":"session 1 wrote step1.txt\n\nChanges so far:\n?? step1.txt"},{"idx":1,"instruction":"Write step2.txt","state":"done","handoff":"session 2 wrote step2.txt\n\nChanges so far:\n?? step1.txt\n?? step2.txt"}]
CHECK 2 step 2 prompt carries handoff: true
CHECK 2 files in job worktree diff: ?? step1.txt | ?? step2.txt
CHECK 2 primary checkout untouched: ""
```

## Result

1. A route of 16,000 tokens (below the 32,768 minimum) is refused with its numbers and reason before any session starts (0 agent sessions).
2. A two-step job on a 200,000-token route completes in two fresh sessions; step 2's prompt holds step 1's handoff; both handoffs read back from SQLite after the database was closed and reopened; the scratch primary checkout stays clean.

Not covered here: a real agent or model run (the runner is a stub); the restart and no-second-run cases are covered by `test/coding-job-steps.test.ts`.
