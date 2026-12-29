# A Remote MCP Server on the Tailnet

NERV can use the tools of an MCP server that already runs on another machine, such as a hub on a Raspberry Pi published on your tailnet, through the same deny-by-default registry as a local server ([Tools](memory-and-chat.md#tools)). NERV talks to it over streamable HTTP: JSON-RPC by `POST` to the server's MCP URL, with the answer as JSON or as an event stream.

Nothing is sent to the server until NERV lists or calls its tools. Each call goes only to the URL you registered (redirects are refused). A tool's arguments go to that machine, so only grant tools you mean NERV to use there.

## 1. Register the server

On the server's machine, publish it on the tailnet over HTTPS (for example `sudo tailscale serve --bg 8080`), so it answers at `https://<machine>.<tailnet>.ts.net/mcp`. Then on the NERV base:

```bash
nerv tools add hub https://<machine>.<tailnet>.ts.net/mcp
nerv tools
```

- The id (`hub`) is lower-case letters and digits; it prefixes each tool's name (`hub.hub_overview`).
- The URL must be `https://`. Plain `http://` is accepted only for `127.0.0.1` or `localhost` (a server on the same machine; `localhost` is whatever `/etc/hosts` maps it to, so `127.0.0.1` is the safer choice). A user name or password in the URL is refused: `config.json` is not a secret store.
- Adding a server again under the same id replaces it and drops its old grants.
- `nerv tools` lists each tool with what the server says about it (`read-only`, `destructive`) and whether it is granted.

### A server that asks for a token

Some servers want a token on every call, sent as an `Authorization: Bearer` header (Grover's hub does since its B-031: make one on the hub with `npm run hub -- token nerv --read-only`). Give it to NERV once:

```bash
nerv tools token hub          # paste the token at the hidden prompt, then Enter
nerv tools token hub status   # hub token: set
```

- The token goes to NERV's private key store (`mcp-tokens/` in NERV's home, readable only by you), never to `config.json`, Git or a log; `status` says only whether it is set. `nerv tools remove hub` deletes it with the server.
- It is sent only to the host it was set for: a server added again at another host has no token until you set one there.
- Without one, `nerv tools`, `nerv modules` and `nerv doctor` say `<host> needs a token (HTTP 401): set it with nerv tools token hub`; with one the server refuses, they say so and name the same command. Run it again with the new token; the running service uses it at its next call.

## 2. Grant tools, each with an effect class

No tool is offered to Misato until you grant it. The effect class you choose decides how the gate treats each call:

| Effect | Pattern | What happens on a call |
|---|---|---|
| `read` (default) | Green | runs at once |
| `write-external` | Orange | the MAGI vote; Blue after untrusted input, such as an earlier MCP result in the same request |
| `irreversible`, `physical` | Blue | you approve each call on a card; it runs once you approve |

```bash
nerv tools grant hub/hub_overview                         # a read, EVA-00
nerv tools grant hub/hub_take_cuttings --effect write-external
nerv tools grant hub/hub_run_pump --effect physical       # hardware: a card for every call
```

- Without `--effect`, a grant is a `read` (Green: it runs without asking). A tool that carries no annotations is not checked against that default, so choose its class deliberately: give anything that changes state, records or hardware the class that fits it.
- A tool the server marks as not read-only cannot be granted as `read`. A tool it marks as destructive must be `irreversible` or `physical`, so every call is yours to approve.
- `write-local` is refused for a server on another machine: its changes are outside this base.
- A change runs in EVA-01 by default (`--eva 01`); EVA-00 is shadow work and refuses outside effects. EVA-03 does not run yet.
- A grant is pinned to the tool's description. If the server changes it, the grant is suspended until you grant it again.
- `nerv tools revoke hub/hub_run_pump` withdraws a grant; `nerv tools remove hub` removes the server and its grants.
- `nerv modules off hub` turns the server off without losing anything: Misato is offered none of its tools, its dashboard cards hide and nothing calls it, while its grants stay in config.json. `nerv modules on hub` brings it back with the same grants (a tool whose description changed meanwhile stays suspended). The same switches are in the Modules panel on the full dashboard. See [Modules](#modules).

For a hub that drives hardware, a sensible start: its read tools as `read`, its record-keeping tools as `write-external`, and every tool that moves hardware as `physical`.

## 3. When the server cannot be reached

An unreachable server is reported, not hidden:

- `nerv tools` prints `could not list its tools:` with the reason: `<host> is unreachable (<code>): is that machine on, and is this one on the same tailnet?` for any failure to connect (refused, reset, closed, no route or name, a connect timeout; `<code>` is the one the system gave), a certificate this base does not trust, `HTTP 404` (check the path ends in `/mcp`), no answer in time, or not an MCP server.
- Its granted tools leave Misato's list and appear as suspended, with the same reason, in the dashboard's Tools panel (`GET /api/tools`). They come back by themselves once the server answers again.
- An action you approved while the server was unreachable does not run. Misato is told it was approved but did not run, and why.
- An approval issues a single-use grant that lasts 60 seconds. NERV normally makes the call within a few seconds of your approval. If it gets to it later (for example, the service was stopped), the call does not run and Misato says why: ask again. An approval never runs a call twice.

## The coordinator's live index

The coordinator's live index (every project's backlog, rebuilt from git) is an MCP server on the same machine, at `http://127.0.0.1:7380/mcp`. Install and start it first ([its install page](https://github.com/voidbrain/coordinator/blob/main/docs/live-index-install.md)), then register it under the id `coordinator` and grant its read tools as reads:

```bash
nerv tools add coordinator http://127.0.0.1:7380/mcp
nerv tools grant coordinator/waiting_on_me
nerv tools grant coordinator/blocked_by
nerv tools grant coordinator/record_lookup
nerv tools grant coordinator/work_graph
nerv tools grant coordinator/record_document
nerv tools grant coordinator/search
nerv tools grant coordinator/project_health
nerv tools grant coordinator/gap_review
nerv tools grant coordinator/runway
```

The full dashboard (open it with `nerv open full`: typing `/full` in the address bar reloads the page and asks to sign in again) then shows a short status card with a link to the Workshop page (`/workshop`, the one planning page, in the same signed-in app and filling the window). The Workshop's Steps tab is the dependency graph read from `work_graph` (`GET /api/live-index/graph`), with Graph, List and Tree views; Order and Charts are its other tabs. List shows every open step marked for you (decisions, checks, purchases, hardware) in queue order, with its project, step and record IDs, kind, area and your hours; a click opens the task panel, which renders the record and links the step's procedure inside NERV, with Open on GitHub beside it. The card also says how old the index's snapshot is and which projects it could not read (their work is unknown, not none). It reads the index through these grants every 5 minutes and on Refresh, and keeps only the last good answer of each read in NERV's database: when a read fails, the page shows that answer with one line on top saying how old it is and why the index could not be read, retries in the background (after 30 seconds, then up to every 5 minutes), and actions that open a PR or a record wait for a fresh index (F-196). The grants: `waiting_on_me` for the snapshot's age and the unreadable projects, `work_graph` for the Workshop, `record_document` for the task panel, `project_health` and `runway` for the Workshop's Summary tab (each project's open steps, agent runway, harness version, last audit and periodic reviews, an overdue one said in words; its Rules section reads every project's rules from the index's clones on this Mac, `~/.coordinator-index/clones`), `gap_review` for its Gap review (proposals only, each with what is wrong, where, the evidence and the project that would fix it; nothing is written from them), `search` for the search box at the top of the Workshop (it finds open records and steps of every project by their text, in any language they are written in, and a result opens the task panel; when nothing matches, New record drafts a record with the query as its title in the project you pick, as one PR to that project behind your Orange card, written only after you approve); `blocked_by` and `record_lookup` are for questions in chat. Until the server and grants exist, the card shows the commands still to run; a grant other than `read` is not used; when the index is not running and no earlier answer is kept, it says so, never that nothing waits.

## Blueprints

🏗️ Blueprints (designs, their parts lists and part files) is an MCP server over stdio on this machine: NERV starts it. Register it under the id `blueprints`, with the absolute paths of its checkout, its data folder and its files folder (and, for `bom_check`, FPVBuddy's MCP address), then grant its three read tools as reads:

```bash
nerv tools add blueprints node <blueprints-checkout>/src/mcp.ts <data-folder> <files-folder> [<fpvbuddy-mcp-url>]
nerv tools grant blueprints/blueprint_lookup
nerv tools grant blueprints/bom_check
nerv tools grant blueprints/part_file
```

Misato is then offered them with no card (Pattern Green); what they return is outside text, so the conversation that read it is tainted, as for any MCP tool. Only these three are granted as reads: a tool Blueprints may offer later that changes things (upload, unlink) is refused as a read and can only be granted as a change, so the gate decides each call. The guard follows the server: registered under another id, a server that names itself `blueprints` gets the same refusal at `nerv tools grant` (a grant written by hand in config.json is not checked, so keep the id `blueprints`). `nerv modules` lists it as Blueprints, and `nerv modules off blueprints` turns it off like Grover.

## Modules

`nerv modules` lists every module with on or off, whether it answers and how many tools it gives Misato: each MCP server, and the built-in packs. FPVBuddy is one module: today it is the built-in FPV pack (batteries, fleet); when the FPVBuddy server is registered as `fpvbuddy` it joins the same switch. Cooking is its own module.

```bash
nerv modules
nerv modules off grover
nerv modules on grover
```

Off is stored in config.json: `"off": true` on the server's entry in `tools.mcp`, or `"packs": {"fpv": false}` for a pack. Off differs from `nerv tools remove`, which deletes the server and its grants.

## Listing names without addresses

`nerv tools --names` prints one JSON object with the active MCP server ids, their granted tool names and the configured coding repository names, sorted by name:

```json
{
  "servers": [
    { "id": "coordinator", "tools": ["waiting_on_me", "work_graph"] }
  ],
  "codingRepos": ["nerv"]
}
```

- No URL, command, argument, token or path is ever printed on stdout or stderr, also when `config.json` is invalid. Coding repositories are named by their configured name, never by path.
- A server turned off with `nerv modules off` is left out, because NERV cannot use it; nothing configured gives empty lists.
- It reads `config.json` alone: no server is started or asked, so a grant suspended by a changed tool description still shows.

## Check it

1. `nerv tools`: the server's tools are listed, each granted one with its effect class and EVA.
2. Ask Misato something a read tool answers (for the hub, "How is the tent?"): she answers with no card.
3. Ask for an action you granted as `physical`: a card appears, and the call runs only after you approve it.
