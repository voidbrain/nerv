# Keep the local model warm (F-144-T01)

**Decided by the owner on 2026-11-26** in chat: "ollama a+b, c as option in dashboard". A: keep the role models loaded longer after their last use; B: warm them at known moments; C: an optional "keep loaded always" setting in the dashboard, off by default.

## How the keep-alive reaches Ollama

Ollama unloads a model some minutes after its last request (5 by default) unless the request carries `keep_alive`. NERV calls the local route through Ollama's OpenAI-compatible `/v1/chat/completions`, whose documentation does not list `keep_alive`, so it was probed live.

**Probe, 2026-11-26 on the owner's Mac** (Ollama 0.40.16, `gemma4:e2b-it-q4_K_M`, one-token replies, then `ollama stop`): `/v1/chat/completions` with `"keep_alive": "17m"` left the model loaded "16 minutes from now" in `ollama ps`; with `-1`, "Forever"; streamed with `"3h"`, "3 hours from now".

**Choice: `keep_alive` in the same `/v1/chat/completions` request**, on the local route only.

- No second request and no change to the streamed call, its structured outputs (B-136) or its reply parsing.
- The alternative, a prompt-less `POST /api/generate {model, keep_alive}` after each reply, was built first and dropped: a second request per reply, and it confused every test double that answers each request as a chat reply. The same prompt-less request remains the right tool for warming a model at known moments (part B, F-144-T03), where there is no chat call to carry it.
- The cloud route never carries it. A local route that is not Ollama (LM Studio, for example) receives one unknown field.

## Time to first token, cold and warm (F-144-T05)

The brain times each local call from its request to the first streamed part of the reply. The call is **warm** when the same brain had that model answer within its keep-alive (or the model is kept always), **cold** when the last answer is older than that; the first call after a brain start cannot be told and is not counted. This is an inference, chosen over asking Ollama's `/api/ps` before every call (the step's first option), which would add a request to each reply; a model another program unloads (an image run) is counted warm by mistake. Each sample goes to an in-memory series per model, cold or warm, the last 50 of each, with no prompt text. `GET /api/doctor` and `nerv doctor` show `firstToken`: per model, the median and sample count cold and warm, or "no data yet". The series starts empty with each brain. The dashboard figures are F-144-T07.

## The settings

In `config.json`, under `models.local`:

- `keepAlive`: whole seconds, minutes or hours (`90s`, `30m`, `2h`), from 1 minute to 24 hours; default `30m`. Any other value is refused when the configuration is read, so no free string reaches Ollama.
- `alwaysLoaded`: `true` sends `keep_alive: -1`, so the model stays loaded until Ollama stops or something unloads it. Off unless set; turning it off keeps `keepAlive`. A pinned model holds its memory (about 16 GB for `gemma4:26b`) against virtual machines and image runs.

Both apply to every role on the local route (Misato on the local route, Casper and the consultant), because they share the same local call. The dashboard Settings and `PUT /api/models` (`warm: {keepAlive, alwaysLoaded}`) change them without a restart.

## Warming at known moments (part B, F-144-T03)

The brain answers `model.warm`: it skips when a live request holds or waits for the local model, and when `/api/ps` already lists it; otherwise it sends a prompt-less `POST /api/generate {model, keep_alive}` to Ollama's native API (the local `baseUrl` without `/v1`). Two requests at once share one load. Every failure (Ollama down, a route that is not Ollama) is an outcome in the service log, never an error for the caller.

- **Service start**, which is also the restart after an update: `nerv serve` asks once the runtime is up.
- **Before the daily brief**: the brief's minute tick asks once when the brief is 90 seconds away or less. The brief and reminders are written without a model; the warm-up is for the owner's reply to the brief.

## Image runs (F-144-T06)

Who unloads the models: 🤖 Gauntlet's image runner (`gauntlet-protocol`, `examples/image-generation-v1/runner.mjs` and `generate.mjs`). Before generating it refuses while Ollama lists a loaded model, or with `--unload-ollama` unloads each one through Ollama's API (`keep_alive: 0`), never by stopping a process; after generating it frees ComfyUI (`POST /free`). Nothing in NERV calls `ollama stop`.

The contract on NERV's side: during an image run NERV neither loads nor warms the local model. Before a warm-up the brain asks ComfyUI on its default loopback address (`GET http://127.0.0.1:8188/queue`); a job running or queued is an image run and the outcome is `image-run`, without even asking Ollama. The runtime then tries again each minute and gives up after 30 minutes (the next known moment warms again). ComfyUI stopped or unreadable is no image run. A pinned model (`alwaysLoaded`) is not reloaded by NERV after the runner unloads it: the next reply loads it, as the owner's own request. Not covered: an image program other than ComfyUI on its default port.

## Reconsider when

Ollama drops `keep_alive` from `/v1`, NERV moves its local calls to the native API, or a local route that is not Ollama refuses the field.
