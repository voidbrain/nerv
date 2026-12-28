# Memory, Chat, Tools, and Gate Rules

## Talking to Misato

With the service installed, commands run as `nerv <cmd>` through its launcher ([INSTALL.md](../INSTALL.md), "The `nerv` command"); in a development checkout use `npm start -- <cmd>`:

```bash
nerv chat "Remind me to renew car insurance on 2030-01-15 at 9:00"
nerv chat "What reminders do I have?"
```

- CLI, each Telegram chat, and the dashboard are separate conversations (last 3 exchanges within 30 minutes are included for follow-ups). The dashboard chat's **New conversation** button starts a clean one.
- Once a tool result (for example an MCP answer) has entered a conversation, NERV runs no further outside tools in it, except reads you allowed (see Tools below): Misato says so once and stops. Start a new conversation, or write again after 30 minutes without messages there.
- Misato plans one step at a time (max 6 steps), passing each proposed action through the gate before seeing the result.
- Actions requiring approval pause until decided (`nerv approve ID` / `reject ID`, Telegram button, dashboard, or expiry), then Misato resumes and records the follow-up across restarts.
- Times are converted to your configured IANA `timeZone` before Misato sees them.

## Memory (Lilith)

Misato proposes lasting facts as approval cards (*"remember that my dentist is Dr. Rossi"*); nothing is saved until you approve. If one request contains facts about several subjects, they appear together on one card: edit or remove any fact, then approve the remaining facts together.

```bash
nerv memory list
nerv memory add "I drink coffee at 8"
nerv memory edit ID "I drink tea at 8"
nerv memory forget ID
nerv memory history ID
```

- **Local-only by default:** facts never go to a cloud model unless marked shareable in **Terminal Dogma · Lilith** on the dashboard.
- **Instrumentality:** configure `"instrumentality": {"at": "03:00"}` or `{"when": "idle"}` in `config.json` (or run `nerv instrumentality`) to summarize conversations (`nerv memory episodes`) and propose 3–10 lasting facts as approval cards. A day that has both gets two summaries: one of your own conversations, and one of those with a mail, a web page or an unmarked server. When Misato recalls the second, every change she wants to make in that conversation waits for your card, which says when the summary was written and what it holds. A fact from such a conversation says so on its card too. Summaries written before this rule count by the conversations of their day. After a year a summary loses its words and is no longer recalled; NERV keeps only which conversations it came from, so what it was used for keeps or lacks the mark as before. Failed scheduled runs retry once after an hour in the same local-day slot.
- **LCL context:** each request includes matching facts, up to two matching Instrumentality summaries (local-only), and recent conversation turns within a route-sized token budget.

## Tools

MCP servers are **deny-by-default** and run in NERV's isolated `tools` process (`PATH`, `HOME`, `LANG` only; the node folder is added to `PATH` only for a server started as `node`, `npx` or `npm`):

```bash
nerv tools add files npx -y @modelcontextprotocol/server-filesystem@x.y.z ~/NERV-files
nerv tools
nerv tools grant files/read_text_file --eva 01
nerv tools revoke files/read_text_file
nerv tools remove files
```

- `nerv tools` lists NERV's built-in tools and configured MCP tools through one registry. Every descriptor has a stable version; changing a name, effect, description or argument schema changes that version.
- A bare `node`, `npx` or `npm` runs from the folder of the node that runs NERV, so it works under the service's short PATH; any other bare command is looked up in the service PATH, never through a shell. When it is not found, the error names the folders searched: set the command's absolute path instead. `nerv doctor` lists each server under `mcp` with its tool count or why it cannot start (the service starts the servers, so it needs the service running). A grant on a server that cannot start shows as suspended and comes back by itself once the server starts.
- After a tool result enters a conversation, no outside tool runs there (see above). For a read on a server you run yourself, you can allow it anyway: `nerv tools grant SERVER/TOOL --allow-tainted` (it sets `"allowTainted": true` on that read grant in `config.json`, `tools.grants`); `nerv tools` and the dashboard Tools panel mark such a grant "runs after tool results". Only read grants accept it, on a command server (one NERV starts on this machine) or a `url` server on your tailnet (a Tailscale name ending in `.ts.net`, such as `https://raspberrypi.taildea7a.ts.net/mcp`); a `url` server on the public internet never does. A `.ts.net` name is trusted by its ending alone: use it only for a node of your own tailnet, never one shared with Tailscale Funnel or another tailnet's node. The read still runs no less confined than its grant's EVA class. The risk you accept: text planted in an earlier result could make Misato put data into that read's arguments, which the server receives, and anywhere that tool sends it: never allow a read that fetches URLs, searches the web or calls another service. Granting the tool again without `--allow-tainted` (for example after its description changed) drops the opt-in: that is also how you turn it off.
- Pin package versions (`package@x.y.z`); NERV pins grants to the tool's description fingerprint and suspends a tool if its description changes.
- A grant names an effect class (`--effect read` by default): a read is Pattern Green; `write-external` is Orange; `irreversible` and `physical` are Blue, a card for every call, which runs once you approve it. A tool the server marks as destructive must be `irreversible` or `physical` (`EVA-03` is currently disabled; see the coding-agents area in [docs/areas.json](../areas.json) for planned isolation work).
- A server already running on another machine, such as a hub on the tailnet, is added by its URL: `nerv tools add hub https://<machine>.<tailnet>.ts.net/mcp`. See [A remote MCP server on the tailnet](remote-mcp.md).

## Gate rules (the Scrolls)

While text from outside (a mail, a web page, an outside tool's result) is in a request or in the conversation it continues, every change inside NERV waits for your card too: reminders, lists, schedules, pantry and battery entries. The card names the source and what changes. A document saved from such text keeps its origin: a change after reading it asks too, on any day. So does an answer from saved FPV wiring notes. Reading and answering stay free, and so do changes after your own reminders, facts, and prints. Text from an MCP server you run yourself asks too, until you mark it: `nerv tools mine ID` in a terminal, then type its name (`nerv tools mine ID off` takes it back; `nerv tools` shows "yours"). The mark changes only this rule and belongs to the server's address: with another address NERV asks again. **New conversation**, or 30 minutes without a message, starts clean.

Every action passes the deterministic gate and (for non-Green or cancel/forget actions) Casper's local intent check. Customize via `~/.nerv/scrolls.json` (`chmod 600`; unknown keys or permissive permissions refuse startup):

```json
{ "deny": ["mail.send"], "blue": ["calendar.delete"], "syncThreshold": 80, "maxRejects": 3, "budget": 1 }
```

Test an action directly through the gate:

```bash
nerv act "What is due?" reminders.list
nerv events SORTIE_ID
```

## Configuration bill of materials

Run `nerv bom > runtime.cdx.json` for a privacy-filtered CycloneDX snapshot of configured model roles/digests and granted MCP tools. See [bills of materials](../security/bill-of-materials.md).
