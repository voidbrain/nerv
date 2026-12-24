# Feasibility: Headless Coding-Agent Resume (F-090-T01)

Date: 2026-11-15  
Status: Accepted (feasibility & adapter contract for F-090)

## 1. Supported Resume Commands (Host Probe 2026-11-15)

Probed installed coding-agent CLIs on the macOS host:

- **Claude Code (`claude`, installed on host)**:
  - Observed flags via `claude --help`: `-p` / `--print` (headless non-interactive mode), `--resume <session-id>` (resume an exact session by ID), `-c` / `--continue` (continue most recent conversation in working directory), `--fork-session`, `--bg` / `--background`.
  - Recommended headless invocation: `claude -p --resume <sessionId> "<continuationPrompt>"` executed with `cwd` set to the job's worktree (`F-084`).
- **Other CLIs (`codex`, `gemini`, `agy`)**:
  - Not installed in `PATH` on this host at probe time (`2026-11-15`).
  - Adapter contract: any non-`claude` CLI adapter must pass an explicit startup capability check (`<cli> --help` / version probe) on the target base before admitting a resumable job; unsupported or unverified CLIs fail closed with `needs-attention`.

## 2. Session Identity & Pre-Resume Guards

Every resumable coding-agent job records:

- `agent`: `'claude'` (or verified adapter ID)
- `sessionId`: explicit agent session UUID/ID captured at session creation
- `repoPath`: worktree path (`F-084`)
- `branch`: expected git branch name
- `resumeIntentId`: link to `F-012` durable resume intent

Before spawning the headless resume process:

1. **Branch guard**: Run `git -C <repoPath> rev-parse --abbrev-ref HEAD`; if it differs from `branch` or the worktree is missing, transition to `needs-attention` and do not run.
2. **Idempotency / lease guard**: Claim the `F-012` resume lease atomically; if the intent is already `completed`, `resumed`, or `expired`, return `needs-attention` instead of launching a second run.

## 3. What Survives a Restart

- **Survives NERV / host restart**:
  - NERV's SQLite `resume_intents` state (`sessionId`, `repoPath`, `branch`, `attempt`, `lease`, `status`).
  - Claude Code's on-disk session state under the user's `~/.claude` project directory, keyed by `sessionId` and `cwd`.
- **Does not survive**:
  - In-memory child-process pipes, transient stdout streams, and unpersisted environment variables; the adapter therefore captures `sessionId`, exit code, structured output, and cost summary to disk/SQLite on completion and reports them back to the originating channel.

## 4. Live Binding in `serve`

- The owner records a session that stopped at its usage limit: `nerv session-limit record SESSION REPO BRANCH "ISO reset time+zone" [--prompt TEXT]` (`nerv session-limit list` shows them). The target sits in SQLite next to a resume intent that allows one attempt and stays open for a day after the reset.
- While `serve` runs, the scheduler process checks once a minute and, after the reset, runs `claude -p --resume <sessionId>` once in the worktree, after the branch and worktree recheck. The run is asynchronous, so the scheduler keeps working meanwhile.
- Each outcome reaches the inbox once: the run's output, or **Needs attention** when the branch changed, the worktree is gone, the run failed (a limit still active included), the window closed, or a restart cut the run off. None of these runs it a second time.
- When NERV stops, a running session is ended with it, within the 5 seconds macOS gives the service. What a killed NERV left running is ended at the next start, by its process number and start time, and told (B-608-T04).

## 5. Coding jobs (B-614)

Sections 1 to 4 are for sessions the owner records himself. A coding job that stops at its usage limit never goes on with that command: it would run outside the job's sandbox and limits. It goes on once, after the reset, as a new run of the same job (`CodingJobs.resumeLimited`), with the job's own command and `--resume <sessionId>`:

- **What is recorded:** the session, the job's branch and commit, a Git tree of its files, the sortie it runs under, what it has spent and a hash of what it was told, in NERV's database, when the run has ended. A job whose cost is not known does not go on. HEAD of a job's worktree is detached (B-392), so the branch's commit is compared, not the name Git gives the current branch.
- **Who starts it:** its queue, as any step (`startQueueStep`), so all that holds a queue holds it; for a job of the owner's own the pass of section 4, which waits for the repository, an update, the disk and 90% of the window. A queue's card that tells its agent something else than the session was told (note or brief) starts a new job.
- **Who ends the wait:** the owner, with Stop or by asking for changes; a queue then leaves the step to him. Stop is for the job: when his yes comes after the job went on, it ends the run that went on (also one started again after a package install), never a run he asked for since.
- **What refuses the plain command there:** `nerv session-limit record`, `executeHeadlessResume`, the Claude Code adapter (`inJobWorktree`) and the engine (`coding-job` intents).
- **Agents:** claude only. Others, and jobs with several steps, say at the limit that they do not go on by themselves.
