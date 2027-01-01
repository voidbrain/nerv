# An Agent's Queue Batch over MCP

A coding agent works through its queue's batch: it reads which steps the batch holds and reports each one done (with its PR), skipped (with why) or open again. With a shell it runs `nerv queue N`. An agent whose shell cannot write to `~/.nerv` (Codex's `workspace-write` sandbox, a Claude session that asks before each shell command, a local model with an uneven shell tool) reaches the same batch through `nerv mcp-queue`, an MCP server its own client starts.

A Codex session's MCP servers run outside its sandbox (checked 2026-12-11 with Codex CLI 0.171: a server started under `workspace-write` wrote outside the workspace), so the server can update NERV's database while the agent's shell cannot.

## The batch note and step briefs

What a hand-edited queue file used to say beside its steps lives in NERV since F-185-T07, so no file in `~/nerv-nights` is written for a batch: `nerv queue N freeze STEP… --note "harness code: PR, no landing" --brief "alpha:F-001-T02=after item 1"` keeps a one-line batch note (up to 500 characters) and a one-line brief per step (up to 200, `--brief` once per step). `nerv queue N`, `--json`, `queue_batch` and the River's running batch show them (the note in the batch's head, each brief on its step's card). The rules an agent follows stay in each repository's `AGENTS.md`. A batch the service freezes on its own has neither.

Every batch opens with an instructions step (F-185-T09): `nerv queue N` lists it as step 0, and `nerv queue N brief` (`queue_batch` over MCP, after the batch) prints the brief the agent reads before step 1, from one template in `src/batch-brief.ts`: the batch's steps in order, its repositories and their worktree rules, the procedures to read, the checks before a PR, record IDs after fetch, landing through the landing queue, the rules for owner decisions, stopping its processes, and the closing sweep and report the batch ends with. A rule every batch's agent is told changes there, once.

## Showing an agent outside NERV's runner

An agent started on a step of its own, outside every queue, begins with `nerv agent brief --step REPO:ID` (`--name` when there may be another on that step): it prints the step with its record, the decisions that name the record and what was found before, from the project's `main`, and shows the agent on that step. Without a step of the plan, or on a closed one, there is no brief.

An agent NERV did not start (a Claude Code session's subagent, say) shows in the River while it runs when it says so: `nerv queue N start STEP --runner R` when it starts a step of the batch, again with the next step when it moves on, and `nerv queue N end` when it stops. The queue's head names that runner and its step runs now; after `end` the head still names who ran the batch. A lander shows in the Landing zone on its own: NERV reads the lock every merge-when-green run holds for its repository, so the PRs it waits on show before any train branch exists.

## Closing a batch

Once every step is done or skipped, `nerv queue N sweep` prints the closing sweep's proposal from evidence (each done step's PR, the CI run on the commit that reached `main`, its category and acceptance, read through `gh`): which steps close and which stay implemented, with the reason. The agent turns it into the records-only sweep PR, then records the sweep (`nerv queue N sweep done --note "<PRs>"`) and the report (`nerv queue N report --file PATH`). After the report, NERV's service freezes the queue's next batch at once: the closed batch's skipped steps first (a step skipped twice stays out and the command says so), then the next ready steps no other queue holds. If the service was not running, `nerv queue N` says "Next batch not frozen" and `nerv queue N next` retries. The report also takes the agent hours the batch took and whether the agent's context ran out (`--hours 3.5 --context-out`; `hours` and `contextOut` over MCP): a queue's next batch is filled up to its budget, the median of the hours done in its last 5 batches that ran out of context or finished, skipped steps included (6 h until one is recorded), and the Timeline's info states each queue's budget and its basis (F-185-T17). A step whose prerequisite in another repository is merged but in no published release of it (a repository that tags its releases, as Bricks does) is not ready: the freeze leaves it out, carried or not, and says why (F-185-T22).

For a batch NERV closes by itself, NERV opens that PR (F-185-T39): one per repository at a time, with no approval card, for the steps whose PR merged on green CI, those of a later sweep included. It changes only their task files, each as `main` has it then. It closes a step only when the last dated line of its acceptance ends with "Nothing is left to check." and its `prs` name the merged PR; whoever builds the step writes that sentence when it is true. Any other step stays open for a person, and the sweep's note says why. It waits while the repository is at its limit of open PRs or another sweep PR is open. NERV does not merge it.

A step that waits only for a look at a role or a duty of the installed NERV says so with an exact mark in its acceptance: `[look: role planner]` or `[look: duty main-ci]` (F-185-T53, `src/own-look.ts`). Once its PR is merged on green CI and the service runs it, NERV reads what that role or duty last left since the service started: a good run marks the step, in the queue and in the owner's digest, with what NERV saw and when. NERV does not close the step for it. With no good run three days after the merge, or with a name NERV does not have, the owner gets the look with what to look at. A mark on another project's step is never answered from NERV's data.

## Configure the agent's MCP client

Point the client at the install folder and name the queue (1 to 8). For example:

```json
{ "mcpServers": { "nerv-queue": { "command": "node", "args": ["<install folder>/src/cli.ts", "mcp-queue", "--queue", "1"] } } }
```

The server reads `NERV_HOME`, else `~/.nerv`; add `"--home", "<path>"` when the client passes no environment.

## What the agent can do

- `queue_batch`: the queue's latest batch, as `nerv queue N --json` prints it, with the wait for open PRs, then the batch's brief (`nerv queue N brief`).
- `queue_progress`: `step` (`repository:ID` of this batch), `state` (`done`, `skipped` or `open`), optional `pr` and `note` (one line, at most 500 characters; required for `skipped`).
- `queue_progress` with `step: "sweep"`: the closing sweep once every step is done or skipped, with `nerv queue N sweep`'s rules: `done` names its PRs in `note`, `skipped` says why, no `pr`.
- `queue_report`: `text`, the batch report (1 to 8000 characters, with the headings Landed, Failed, Waiting on the owner and Next batch), as `nerv queue N report` takes it. Unlike the command it does not ask the service to freeze the next batch; `nerv queue N` then says "Next batch not frozen" until `nerv queue N next` asks for it.

Refused input comes back as a tool error with the reason. The queue is fixed when the server starts; freezing a batch, changing its steps or another queue's progress stay with the owner and `nerv queue`. Each call opens the database after NERV's start-up checks run again, so an update or promotion that starts during the session refuses the next call. Queue progress is the agent reporting on its own work: like `nerv queue`, it does not go through the Ledger.
