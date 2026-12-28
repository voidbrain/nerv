# Model usage and cost

Model usage accounting covers direct asks, Misato planning turns, Casper reviews, consultant/pilot advice and Instrumentality digests. The coordinator persists an unknown record in the scheduler's SQLite database before dispatch to the brain. A reply completes it with provider accounting. A timeout, killed brain or interrupted coordinator leaves it unknown, including after restart; unknown tokens and spend are never zero. A completed request that made no provider call (for example, a disabled consultant) is `not-called`.

`GET /api/model-usage?limit=20&before=SEQUENCE` returns newest-first pages (`items`, `next`). Use `next` as the next page's `before`; null ends the history. It requires the admin token or a dashboard session; read-only native clients and the socket cannot access it. The live `/dashboard/` Battery tab renders these pages. It shows page-scoped currency subtotals with unavailable calls counted separately, actual/requested models, tokens, duration/outcome and price provenance. It shows no invented daily total, limit or forecast.

Each record contains its operation, stable ID and start time, plus an observation when available: route, requested model, returned model, input/output token counts, cache-read/cache-write tokens, elapsed milliseconds and success/refused/error outcome. Numeric token counts are **measured**, reported by the provider; null means **unavailable**. Duration measures the adapter's elapsed time, including the response, rather than model compute time. The returned model is unavailable when the endpoint omits it; the configured model is never substituted into that field. The existing public ask reply retains its configured-model fallback for compatibility.

Local OpenAI-compatible input counts include cached input; pricing subtracts that cache bucket before applying ordinary input rates. Anthropic input, cache-read and cache-creation buckets are separate. Missing cloud cache counts prevent a cost estimate. Automatic SDK retries are disabled so an API attempt cannot hide additional charged requests behind one observation. Same-provider server-side fallback stays enabled; only the provider's returned accounting is observable. Failed requests may have been billed even when the provider supplies no usage. A refusal with reported usage retains that usage. No prompts, completions, endpoint URLs, raw provider errors or credentials are stored for accounting.

## Agent allowance rings

F-170-T06: `GET /api/usage` (admin token or dashboard session) reads the allowance snapshots the harness work-usage tool keeps (`node tools/work-usage.mjs allowance` or `claude-status`; project-harness F-048), from `allowances/` in the store at `NERV_WORK_USAGE_STORE`, default `~/.local/state/project-harness/work-usage`. It keeps the newest snapshot per provider and returns each window's share used, the even-pace share for the time gone (`expectedPercent`, null when the window or its reset is unknown) and a tone: `ok` at or under the pace, `warn` up to 10 points over, `danger` beyond. A missing store answers `{ "state": "unavailable" }`. The header of `/full` and `/workshop` draws one 🧱 Bricks ring per window (S session, W week, M month), named in words, with the snapshot's age; with no snapshot it shows nothing, never zero.

### Codex

B-439-T10: NERV runs `node tools/work-usage.mjs collect-codex` itself (`src/codex-usage.ts`): at its start, every 30 minutes and once after each Codex job, one at a time. It asks codex's own app server for the limits, with no model call, and writes the reading to the same store. With no `codex` on the path, or no login (`codex login status`), no app server starts and nothing is said. A reading that fails is said once in the log, and the last one stays, with its time. The collector stops after 10 seconds and ends its app server; NERV then ends its whole process group.

A Codex account can have one 30-day window and no other. It is one ring, M, and it takes the place of the 5-hour window in the queues' stop at 90%.

### Antigravity

B-439-T09: on macOS NERV's service runs `agy usage --json` about every 5 minutes, one at a time, with a 20 s limit (`src/agy-usage.ts`); it starts no conversation and uses no tokens. The last reading is kept in `antigravity-usage.json` in the data home: only each window's id, length, share used and reset, never another word agy prints. NERV reads it itself, and not the harness collector, because the harness store takes only Claude's and Codex's allowances. The rings are the Gemini windows (S 5-hour, W week; there is no month); the Claude and GPT models' windows open under the name, by pointer, touch or keyboard. A window that agy names without its share is "not known": the zero of a used-up window may be what it leaves out, so it is never shown as free.

A signed-out agy opens the browser and asks for a code. So it runs under a `sandbox-exec` profile that lets it start only macOS's keychain command and ask LaunchServices nothing, with no terminal and its updater off; where there is no `sandbox-exec` (Linux, Windows) it is not run. A sign-in it asks for, on either output, ends it and everything it started at once, and it is asked again after an hour. What it started also ends with a normal answer, unless it began a session of its own: such a helper outlives the reading, still in the sandbox. An answer never takes longer than the limit. The running agy is noted in `antigravity-usage.pid`, so one that a killed NERV left behind is ended at the next start, if the program and its start time are the noted ones. Not installed, signed out, no Gemini share or no answer reads "no limit known" with the reason. An answer that fails keeps the last reading with its time, which turns into "no reading since" when its window is over.

The queues read the same readings (`allowanceReadings`): `antigravity` is Gemini, `antigravity-others` the Claude and GPT models, and `allowanceProvider(runner, model)` names the one a job counts against (B-492-T01). A window without its share is in a reading's `unknown`.

## Price snapshots

Optionally create `model-prices.json` in NERV_HOME, an array of explicit price snapshots. Each snapshot uses an exact route and **returned** model; there are no family guesses or built-in rates. It records ISO currency, source URL and price date. Rates are per million tokens. This neutral example is illustrative, not a provider quote:

```json
[
  {
    "route": "cloud",
    "model": "example-model",
    "currency": "USD",
    "source": "https://provider.example/pricing",
    "asOf": "2026-11-07",
    "input": 2,
    "output": 10,
    "cacheRead": 1,
    "cacheWrite": 3
  }
]
```

All four rates are required, finite and nonnegative. Sources must be HTTPS URLs without credentials, query parameters or fragments. Duplicate route/model snapshots invalidate the file. Missing or invalid snapshots leave cost unavailable without preventing the model reply. The matching snapshot is stored with the call so later edits do not rewrite historical estimates. A reported zero token count can produce zero estimated cost; a missing count cannot. Local compute has no assumed zero price.

Cost status is **estimated**, calculated from measured tokens and the explicit snapshot, never an invoice total. Discounts, taxes, batch or special-context pricing require a suitable snapshot; no currency conversion or aggregated mixed-currency total is inferred. Pricing configuration is read at completion. Accounting does not enforce a pre-call budget, change the action gate, reconcile the declared action cost or guarantee provider billing completeness.

`test/model-usage.test.ts` checks provider usage, unknown values, fallback attribution, cache pricing, refusals, no hidden retries, restart persistence, access boundaries and a known synthetic call through the real brain/coordinator/scheduler/HTTP join. It does not spend money on a live provider.

The dashboard uses `GET /api/dashboard/stream`, a header-authenticated fetch/SSE invalidation feed. On connection and database changes it re-reads bounded authenticated pages; there is no event replay or write retry. One shared 500 ms revision read detects both scheduler and external CLI SQLite writes. At most eight streams are accepted, slow readers disconnect, sessions are rechecked before notifications, and shutdown closes streams. A `queues` event says that a queue's health changed (F-185-T21), an `updater` event that NERV's own update moved; neither needs a database change. No payloads, credentials or revision counters are broadcast. A ten-second heartbeat keeps idle connections alive; the browser reconnects after failures and retains the three-second recovery poll. This is live refresh, not durable event delivery.
