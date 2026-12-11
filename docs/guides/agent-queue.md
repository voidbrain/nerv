# An Agent's Queue Batch over MCP

A coding agent works through its queue's batch: it reads which steps the batch holds and reports each one done (with its PR), skipped (with why) or open again. With a shell it runs `nerv queue N`. An agent whose shell cannot write to `~/.nerv` (Codex's `workspace-write` sandbox, a Claude session that asks before each shell command, a local model with an uneven shell tool) reaches the same batch through `nerv mcp-queue`, an MCP server its own client starts.

A Codex session's MCP servers run outside its sandbox (checked 2026-12-11 with Codex CLI 0.171: a server started under `workspace-write` wrote outside the workspace), so the server can update NERV's database while the agent's shell cannot.

## Configure the agent's MCP client

Point the client at the install folder and name the queue (1 to 8). For example:

```json
{ "mcpServers": { "nerv-queue": { "command": "node", "args": ["<install folder>/src/cli.ts", "mcp-queue", "--queue", "1"] } } }
```

The server reads `NERV_HOME`, else `~/.nerv`; add `"--home", "<path>"` when the client passes no environment.

## What the agent can do

- `queue_batch`: the queue's latest batch, as `nerv queue N --json` prints it, with the wait for open PRs.
- `queue_progress`: `step` (`repository:ID` of this batch), `state` (`done`, `skipped` or `open`), optional `pr` and `note` (one line, at most 500 characters; required for `skipped`).

Refused input comes back as a tool error with the reason. The queue is fixed when the server starts; freezing a batch, changing its steps or another queue's progress stay with the owner and `nerv queue`. Each call opens the database after NERV's start-up checks run again, so an update or promotion that starts during the session refuses the next call. Queue progress is the agent reporting on its own work: like `nerv queue`, it does not go through the Ledger.
