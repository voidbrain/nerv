# Headless coding jobs (F-090 stages 1 and 2)

Status: proposed 2026-12-02 (F-090-T05). Owner direction 2026-11-27 (chat, PR #889): coding agents run "all in NERV",
headless jobs and a job view first, web terminals later.

## What a job is

A coding job is one coding agent run, headless, on one backlog step (a task JSON id such as `F-153-T06`) or on the
owner's own words, in **its own fresh worktree** of an allowlisted repository (F-084's `runCodingJobInWorktree`).
The agent edits, runs the repository's checks and commits on the job branch. It never pushes: pushing and opening the
pull request stay the existing `coding.push_pr` action (Orange, owner approval with the diff summary). Merging stays
outside NERV: `merge-when-green` on all-green checks only.

## Agents and exact command lines

All three use the owner's existing command-line logins on the base; NERV stores no keys or tokens.

| Agent | Command (run with the worktree as the working directory) | Result read back |
|---|---|---|
| Claude Code | `claude -p <prompt> --output-format json --permission-mode acceptEdits --max-budget-usd <limit> [--model M]` | the JSON result: final text, `total_cost_usd`, token usage, session id (for resume, F-090-T04) |
| Codex | `codex exec --json -C <worktree> --sandbox workspace-write [-m M] <prompt>` | the JSON event stream: final message, token counts; cost is not reported (recorded as unknown) |
| OpenCode | `opencode run --model ollama/<model> <prompt>` (OpenCode is not installed on NERV-01 on 2026-12-02: a missing binary is a named setup error) | final text; tokens from Ollama, cost 0 (local) |
| claude-sdk (F-213-T02) | the Claude Agent SDK (`@anthropic-ai/claude-agent-sdk`) in the worktree: tools Read, Edit, Write, Glob, Grep, Bash; edits inside the worktree allowed, any other call the owner's own allow rules do not allow denied (the default mode, which `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB` forces); the owner's user settings only, never the repository's; model `claude-sonnet-5-5` (default) or `claude-haiku-5-5` | the result message's final text; tokens and cost as the API-credit proxy counted them from the API's replies; billed to the owner's Console API credit |

claude-sdk is the one exception to "NERV stores no keys": the owner's Console API key, set with `nerv job key` at a
hidden prompt, lives in NERV's private key store (`seat-keys/api-credit`, mode 600) and stays in NERV's process;
`nerv job key status` says only whether it is set. Owner decision 2026-12-13 ("1 proxy", review of #1587): each job
reaches the API through the API-credit proxy (`src/api-credit-proxy.ts`) on 127.0.0.1 at a port the system picks,
with a random token of its own that works only while the job runs and is revoked when it ends or is cancelled. The
SDK and its CLI get only `ANTHROPIC_BASE_URL` and that token. The proxy forwards `POST /v1/messages` and
`/v1/messages/count_tokens` only, for Sonnet 5.5 and Haiku 5.5 only, swaps in the real key, counts the job's tokens
and cost from the replies (Sonnet $2/$10, cache reads $0.10, Haiku $0.10/$0.50 and $0.50/$2.50 above 100K input
tokens, cache writes 1.25 times input, 2 times for the 1-hour cache; per million tokens) and refuses the job's
requests once that cost reaches its budget. The credit covers the Agent SDK but not the Claude
Code CLI (2026-12-13). Each job stops at `apiCredit.jobUsd` and no job starts past `apiCredit.dayUsd` for the owner's
day (config.json; default $1 and $5), with the reason in words. A job reserves its budget for the day when it starts
and settles to the proxy's count; a job with no result (cancel, timeout, SDK error) keeps the reservation unless the
proxy counted more. The SDK's `maxBudgetUsd` and the proxy both check the budget before a model call and count after
it, so a job can pass its cap by the cost of the calls it has in flight (one, unless it makes several at once). A stream
cut before its last event counts only the output tokens reported so far.

`CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1` removes the job's token from the environment of the agent's Bash, hooks and MCP
servers. `ps eww` on the CLI process still shows the token (2026-12-13, bundled CLI against a local fake API), never
the key: a Bash command could spend what is left of the job's budget through the proxy while the job runs. The proxy
forwards a request body as it is, so such a command could also ask for the API's server tools (web search, web fetch,
code execution, MCP servers), whose fees the token count does not include. The proxy forwards only `content-type`,
`accept`, `anthropic-version`, `anthropic-beta` and `user-agent`, never follows a redirect, and stops the upstream call
when the job hangs up. An edit through a symbolic link that leaves the worktree is denied. On Linux the scrub makes the CLI run Bash in its own
sandbox, which needs `bubblewrap` and `socat` installed; without them every Bash call fails with "Sandbox is required
but failed to initialize" (CI, 2026-12-13). macOS needs nothing more. The real check is in test/api-credit-proxy.test.ts. A job can read what the owner's user can read when the
owner's allow rules let its Bash run code; since 2026-12-13 those rules no longer allow `gh pr merge` or
`node tools/merge-when-green.mjs`, so a job cannot merge. They still allow `git push origin v*` and `gh release create v*`,
which a job may run.

`--permission-mode acceptEdits` (Claude) and `--sandbox workspace-write` (Codex) let the agent edit files in the
worktree but keep shell and network actions under the agent's own guard; `bypassPermissions` and
`--dangerously-skip-permissions` are never used.

## Sandbox and limits

- Working directory: the job's worktree only; the primary checkout and `~/.nerv-app` are never the working directory.
- Environment: an allowlist (`PATH`, `HOME`, `LANG`, the agent's own config variables); NERV's own secrets and
  variables are not passed.
- Limits per job: wall clock (default 30 min), the Claude dollar limit (default 2 USD), and the per-model concurrency
  budget (`src/model-budget.ts`). Cancel kills the process tree; a timeout is a result, not a retry.
- A session limit (the agent reports its plan limit) hands the job to the F-090-T04 resume path once, never a loop:
  the same session limited again, or a resumed run limited again, is Needs attention (F-090-T14).
- A job on a local model holds a lease on that model for its whole run, written in NERV's SQLite; the brain counts it
  before each chat call on the same model, and with every slot held tells the caller at once (F-090-T14).

## Gate and ledger

- **Starting** a job is an owner approval card (repo, step, agent, model, limits, the prompt's first lines). A local
  model job (OpenCode on Ollama) still asks: it writes code and runs commands.
- **Pushing** is `coding.push_pr` (Orange), unchanged.
- The ledger records: job id, repo, step, agent, model, start and end, outcome (tests passed, failed, timeout,
  cancelled, setup error), tokens and cost when known, the branch and the PR when one is opened. No prompt text
  beyond the step id; no output beyond a bounded summary.

## Start

- CLI: `nerv job start <repo> <step-id> --agent claude|claude-sdk|codex|opencode [--model M]`.
- Chat (Italian and English): "fai F-153-T06 con opencode", "start F-153-T06 with codex". Both create the same
  approval card; an ambiguous phrase asks.
- **The service runs every job** (F-090-T08). Approving inside a CLI process would run the agent in that process and
  stop it when the command exits, so `nerv job start` asks the running service to create the card, and `nerv approve`
  on a `coding.start_job` card decides it through the service API. The CLI never runs an agent.
- Chat phrases are read without a model (`src/coding-job-start.ts`): a start verb, one step ID, the agent, and the
  repository ("su nerv", "in nerv", "nerv:F-…", or the only allowlisted one); OpenCode with no model named uses the
  owner's local model. A missing part is one question, never a guess.

## Queue jobs

The number of queues that run is the Timeline's Queues in parallel (none saved: none run). For each queue the service's
queue supervisor proposes one Blue `queue.start_batch` card per batch: each open step with its repository, runner and
model (the step's runner, else the queue's + Queue run, else `config.json` `queueRunner`, default `claude` with its
default model) and the fixed prompt every agent is told. Approving it starts those steps one at a time, each a coding job
as above, through the nervous process (`queue.startStep`, re-checked before every step). A lower count lets the running
step finish and starts nothing more; after a restart a job whose runner is gone stays uncertain until `nerv eva
reconcile`, and the batch asks for a new card. Design: [F-185-T04](../design/F-185-T04.md).

## Stage 2: the job view

- **Live output:** a bounded, read-only stream per job (server-sent events), with tokens and secrets redacted; ends
  with the job.
- **Job data:** PR state, checks, review comments, the diff, changed Markdown rendered (sanitised) and the worktree
  file tree, read through the owner's `gh` login, read-only.
- **Actions:** approve, ask for changes (a follow-up prompt as a new job on the same branch) and stop are approval
  cards. There is no merge button.
- F-090-T12 (assumption, owner to confirm): "approve" is two cards: **Open the PR** (`coding.push_pr`) while the job
  has none, **Approve the PR** (`coding.approve_pr`, `gh pr review --approve`) once it is open. Ask for changes runs
  again in the job's own worktree and branch (`coding.followup_job`); Stop is `coding.stop_job`.

## Out of scope

Web terminals (stage 3), jobs on other bases, and automatic job selection by a pilot (after coordinator:F-019).
