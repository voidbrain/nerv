# F-131 design review: how a quick command passes the Ledger gate

Date: 2026-12-15. Baseline: origin/main at ec3d063c5. Scope: F-131-T01 (list and run API); T02 (buttons) and the MCP Apps page hosting (F-234) only where T01's contract touches them. Read-only review; no code changed.

Inspected: `src/ledger.ts` (`propose`, `preview`, `authorize`), `src/policy.ts` (`ballot`, `patternOf`, `executorOf`), `src/store-sorties.ts:402-446` (external grant branch), `src/runtime.ts:510` (`act`), `src/runtime-approvals.ts:256-411` (`gate`) and `:512-546` (`runApprovedMcp`), `src/runtime-tools.ts:207-252` (`callGrantedMcp`) and `:285-400` (live index reads), `src/alert-poller.ts` (`readGrantedAlerts`), `src/tools-process.ts` (`tools.call`, fingerprint check), `src/mcp.ts:216` (`grantRefusal`), `src/nervous-process.ts:122` (granted tools to the Ledger), `src/server.ts:399-448` (auth tiers).

## What exists today

- Chat path (Misato, F-021): `gate` -> `actions.act` -> `Ledger.propose` -> ballot. A granted MCP read in a trusted sortie at stage production is Pattern Green, Sync 100%, no Casper, outcome `grant`; `store-sorties.ts:440` then uses the single-use grant (`authorize`, bound to the args hash), marks the sortie tainted, and the coordinator calls `callGrantedMcp`, which records `actions.finished`.
- Owner surfaces that bypass the Ledger: the live index card and Workshop (`readLiveIndex`, `readLiveIndexGraph`) and the alert poller call `tools.call` directly. They check the grant exists, `effect === 'read'` (live index) and the fingerprint (tools process). They write no ledger event.
- The tools process checks only the fingerprint; the grant check lives in the coordinator.
- Auth: a dashboard session and a paired device are both `admin` (`server.ts:404`); native clients are read-only (GET allowlist only).
- `callGrantedMcp` keeps only `text` (the `structured` answer is typed away) and waits 120 s; `actions.finished` stores up to 8000 characters of text.
- `/api/commands` already exists (the chat slash-command catalog), so the new routes need another name.

## Options

| Option | How | For | Against |
|---|---|---|---|
| A. Direct read (live index pattern) | Check grant, read effect, fingerprint; `tools.call`; no sortie | Least code; structured answer comes back as-is; precedent (F-147, F-160, F-122) | No audit trail; Scrolls `deny`/`blue` not applied; a second way into the tools process next to the gate |
| **B. Owner action through the gate, reads only (recommended)** | Preflight with `actions.preview`; then `act` (sortie, ballot, grant, `authorize`); `callGrantedMcp`; finish the sortie | Same gate and grant binding as chat; Scrolls apply; every tap is in the ledger; no model call for a Green read | A sortie per tap; `callGrantedMcp` must return `structured` and take a timeout; the run must close its own sortie |
| C. Gate with cards allowed (writes) | As B, but non-Green tools create an approval card | One mechanism for every tool | A card's resume goes through Misato's `resumeCore`, which a button has no request for; the task's escalation already sends writes to the owner |
| D. Direct read plus a new ledger event kind | A, plus a `quick.ran` event | Audit without a sortie | New event schema and a second gate in all but name |

## Recommendation: B, restricted to reads

1. **Saved list** (settings, validated on save): `{ id, label, server, tool, args }`; `args` a plain object, at most 8192 bytes (the Ledger's `MAX_ARGS_BYTES`); unknown keys rejected; unique ids. Saving refuses an unknown server, a tool the server does not list, a tool not granted, a grant whose effect is not `read`, and an EVA-03 grant. The listing marks each command available or unavailable with a reason (module off, grant revoked or suspended, effect changed), never guessed.
2. **Run endpoint** takes only the command id (`POST /api/quick-commands/<id>/run`). It never accepts server, tool or args from the request, so it cannot become a "call any granted tool" API.
3. **Gate**: open a sortie titled with the label; call `actions.preview`; run only when the pattern is Green and no intent check is needed; otherwise refuse before `propose`, with the reason, so **no approval card is ever created by a button**. Then `act` at stage production. A Scrolls `deny` gives a recorded reject. A `grant` uses the single-use grant as chat does.
4. **Call**: `callGrantedMcp` with a bounded timeout (about 20 s, as the live index uses) and returning `structured` too. Return the answer as it came (surface payload, MCP Apps page reference or link); NERV builds no view.
5. **Close**: finish the sortie as done or failed in every case, including a tools-process failure (today only `fleet.print` closes itself in `finishedExternal`).

Why: the button then adds no capability that chat does not already have (the same granted reads, the same Scrolls), it leaves the same audit trail, and it needs no new gate or event kind. Option A's precedents are fixed, NERV-owned reads of the coordinator; a list the owner edits is open-ended, so it belongs behind the gate.

## Risks

- **What a quick command could bypass**: Casper and cards. That is safe only for Green reads, hence the preflight. A write tool, a Scrolls `blue` tool or a `removes` tool is refused, never carded. Re-check at run time, not only at save: a regrant as a write, a changed description or a module turned off after saving must refuse the run.
- **Who edits the list**: any dashboard session or paired phone (both `admin`). That is acceptable only because the list can hold granted reads alone; record it in the endpoint's comment and test it.
- **Fixed args from config only**: a stolen session can already chat, so no new exposure, provided item 2 holds.
- **Rendering** (T02, noted for the contract): the returned payload is untrusted data from another project. Render it through 🧱 Bricks surface components and never as HTML. Allow a link only when it is `http:` or `https:`. MCP Apps pages open only through F-234's sandboxed host.
- **Taint**: the tap's sortie is marked tainted and closed, and no model reads the result. A later "ask about this" must start tainted.
- **Audit and privacy**: as in chat, the ledger keeps up to 8000 characters of the result text. That is a copy of data, not of screens. The default is to keep it, the same as chat; see the question below.
- **Noise**: one sortie per tap in the sorties list, which is acceptable for an audit trail. Debounce a second tap while one run is in flight.

## Tests T01 needs

1. A join test with `test/fixtures/fake-mcp.mjs` through the tools process, nervous process and HTTP: save a command, run it, get the structured answer unchanged; the ledger shows a Green `grant` ballot, a used grant, a finished action and a closed sortie.
2. Save refusals, one each: unknown server, unknown tool, not granted, non-read effect, EVA-03, oversized args, extra keys, duplicate id.
3. Run refusals with a reason, no `tools.call` and no approval card: grant revoked, regranted as a write, fingerprint changed, module off, tool in Scrolls `blue`; Scrolls `deny` records a reject.
4. A run request carrying `tool` or `args` in its body is rejected.
5. A slow fake server gives a bounded error within the timeout, and a failing one gives its error; both close the sortie as failed.
6. Auth: 401 without a token; 403 for a native read-only client on the run POST.
7. The approval count is unchanged after every quick-command run.

## Owner question (does not block T01)

- When you tap a button, should NERV's log keep the text that came back (as chat does today), or only that the button ran and whether it worked? Default if not answered: keep it, as chat does.

## Result

Design settled: F-131-T01 is ready to build on option B. Writes stay out of quick commands; adding one needs a new owner decision (the task's escalation).
