# F-211: a run's trace (hand-off to Clay)

F-211-T01, 2026-12-12. A Misato turn (a sortie) and the coding jobs it starts, as nested spans on a time axis. NERV derives the spans from what it already logs; nothing new is written. 🗿 Clay drafts the trace view (clay:F-006-T01) from this page and the invented sample `test/fixtures/trace-sample.json`; 🧱 Bricks draws it (bricks:F-050).

## The span

`src/run-trace.ts` (`traceSpans`); `GET /api/sorties/<id>` returns it as `trace` when the sortie logged anything.

| Field | Type | Meaning |
|---|---|---|
| `id` | `string` | Unique in the trace: `turn-<sortie>`, `<kind>-<event sequence>`, or the job's receipt id (`coding-<run>`) |
| `parent` | `string \| null` | The span it runs inside; `null` only for the turn |
| `kind` | `'turn' \| 'consult' \| 'model' \| 'vote' \| 'action' \| 'job'` | What ran (below) |
| `label` | `string` | The tool, pilot, seat or job key, in the log's own words (not translated) |
| `start` | `string` (ISO time) | When it started |
| `end` | `string \| null` (ISO time) | When it ended; `null` while it runs |
| `model` | `string \| null` | The model that answered, when the log names one |
| `tokensIn` | `number \| null` | Tokens sent, as the model call's route reported them (F-211-T03): `consult` and `model` spans; `null` when the route did not report them and on every other kind |
| `tokensOut` | `number \| null` | Tokens returned; same |

Kinds, and the log each comes from:

| Kind | From | Parent |
|---|---|---|
| `turn` | the sortie: its first event to its last, or to its last job's end; open while a job runs | none |
| `consult` | `misato.consult` (the pilot's advice): pilot name, model, `durationMs` | the turn |
| `model` | `misato.step`, `misato.reply`, `misato.asked` (one Misato planning call): tool or `reply`/`asked`, model, `durationMs` | the turn |
| `vote` | each MAGI verdict of a `ballot` with its `durationMs`: the seat | the turn |
| `action` | `action.done`, `action.failed`: the tool, `durationMs` | the turn |
| `job` | the sortie's EVA job receipts (`eva_jobs`; a coding job's `hash` is `agent:model`) | the action whose time holds the job's start, else the turn |

An event's `created` time is when its step ended, so a span starts `durationMs` earlier. A step logged without a duration has no span.

## Where a trace appears

- **A Misato turn**: the sortie detail (`web/src/sortie-detail.ts`, `nerv-sortie-detail`, the Sorties panel of `/full`), under the plan and its ballot.
- **A coding job**: the coding job view (`web/src/coding-jobs-card.ts`, `nerv-coding-jobs-card` on `/coding` since F-174-T11, an open job's detail beside its live output); its trace is the trace of the sortie that started it, with the job's span in focus.

Both pages need English and Italian words for the kinds; labels and models stay as logged.

Screenshots of the two pages as they are today were not taken in this step (Queue A batch 36: no running service with invented data in the worktree); 𖣂 NERV:F-211-T01 keeps that line open.

## Tokens per step (F-211-T03)

Each model call of a Misato turn logs the tokens its route reported in the event that ends it: `misato.consult` (the pilot), `misato.step`, `misato.reply` and `misato.asked` (each planning round) carry `tokensIn` and `tokensOut` beside `durationMs`, so the span built from that event (`consult-<sequence>`, `model-<sequence>`) carries them. A count the route did not report is left out of the event and stays `null` on the span, never estimated.

## Not yet logged

A coding job's runner reports one total (`res.spend.tokens`, said only in its notification), not tokens in and out, so a `job` span's tokens stay `null`. Casper's and the extra seats' votes do not log tokens. Tool calls inside a coding agent (its own planner and child processes) are not logged at all: the job is one span.
