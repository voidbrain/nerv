# Coding-Job Contract (F-084-T01)

Date: 2026-11-15  
Status: Accepted (decision for F-084)

## 1. Purpose

Define the inputs, outputs, isolation boundaries, token-budget admission rules, and owner approval boundary for a NERV coding job (`F-084`) before implementation.

## 2. Job Inputs & Allowlist

- **Repository allowlist**: A coding job only targets repositories explicitly listed in the base's owner-approved repository allowlist (each entry pins `id`, `localPath`, `defaultBranch`, and optional `remote`). Unknown or un-allowlisted paths are rejected fail-closed.
- **Worktree location**: Never edit the primary checkout. Each job creates a fresh git worktree under `<repo>.worktrees/job-<shortId>` branched from `<defaultBranch>` (or `origin/<defaultBranch>`), and removes or archives it when the job settles.
- **Sandbox class**: Runs in `eva-01` (F-049) when local build/test tools are needed without network access, or `eva-02` only when an explicit allowlisted fetch is required; `eva-00` for read-only analysis. Credentials are never mounted into the coding sandbox.
- **Coding agent**: Runs via the configured coding-agent runner (e.g. local CLI agent or worker pilot) with `whole-job` or step-bounded handoff (`F-050`), each step in a fresh session with a persisted handoff so context saturation never silently drops a rule. **Code** (F-128-T02): `src/coding-job-steps.ts`. `coding.start_job` takes `steps` (1 to 20 instructions); the plan and each step's handoff (the agent's closing summary and the diff so far, at most 8,000 characters) live in SQLite (`coding_job_plans`, `coding_job_steps`). Each step runs as one runner call in the job's worktree, with the whole job prompt, the instruction files to reread, the earlier handoffs and its own instruction, and passes admission with that prompt. A step is claimed before it runs and never runs twice: one still claimed after a restart is marked interrupted and the job stops there. `CodingJobs.resume` runs the remaining steps in a new run.

## 3. Budget & Pre-Push Owner Gate

- **Budget**: Each job carries an explicit `maxSteps`, `maxWallMs`, `maxTokens`, and `maxCostUsd` (defaulting to the owner's configured coding-job budget). Exceeding any limit halts the job and reports partial work without pushing.
- **What reaches the owner before a push**:
  1. Compact `git diff --stat` and unified diff summary (plus full diff link/attachment).
  2. Exact test and typecheck commands run and their exit status / pass-fail counts.
  3. Token and cost accounting for the job.
- **Approval gate**: Pushing the branch and opening a PR is an **Orange** (`network-write` / `owner: true`) action on an approval card. Nothing leaves the machine until the owner approves; once approved, the PR URL is returned to the originating channel.

## 4. Instruction Load Measurement & Route Admission

Measured via `npm run rule-load` (characters ÷ 4, confirmed 2026-11-15) and verified against the selected model's own token counter at job admission:

- **Always loaded**: `3,064` tokens (`AGENTS.md`: `3,034`, `CLAUDE.md`: `30`).
- **Typical coding-job startup triggers**: `session-start.md` (`+706`), `pull-requests.md` (`+1,114`), `verification.md` (`+1,494`), `claims.md` (`+1,080`) -> `~7,458` tokens total instruction load (plus `~1,042` when touching Angular `web/`).
- **Admission rule**: Before starting a step, NERV measures the actual instruction load (`AGENTS.md`, `CLAUDE.md`, and triggered procedure files) plus the task prompt using the target model route's token counter (or `chars / 4` conservative upper bound when the provider has no preflight counter). Any model route whose context window cannot hold `instructionTokens + taskTokens + 16,384` tokens of working headroom (minimum `32,768`-token context window for coding jobs) is **refused** at admission with an explicit reason so rules are never silently truncated.
- **Code** (F-128-T01): `admitCodingRoute` in `src/coding-job.ts`, called by `runCodingJobInWorktree` when the job names its route (`options.route`: context window, and its token counter when it has one). It counts `CODING_INSTRUCTION_FILES` (the always-loaded files and the four startup procedures above; `angular.md` is not counted, because the files a step touches are not known at admission) and the task prompt, and refuses before the worktree is created and before the agent starts. Where each coding route's window comes from (F-128-T04, owner's choice "c" on 2026-12-15, [#1803](https://github.com/voidbrain/nerv/pull/1803)): `codingContextWindow` in `src/coding-route-window.ts` takes config.json `codingContextWindows.<agent>.<model>` (`default` for a job with no model) when set, else the model's reported length: for an opencode job's local model Ollama `/api/show`'s `num_ctx` (the window Ollama serves it with), else its `<architecture>.context_length` (its maximum: a server-wide `OLLAMA_CONTEXT_LENGTH` is not in `/api/show`, so on such a server set `codingContextWindows` for the model; a known limit), `KNOWN_CODING_WINDOWS` for claude, claude-sdk (200,000) and codex (272,000). `CodingJobs` passes that window as the route of every job it starts; a window no source knows refuses the job, naming the setting, and a refusal reaches the owner's inbox with the measured numbers and no worktree.
