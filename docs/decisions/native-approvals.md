# Native approval cards and owner authority

Accepted implementation contract, 9 November 2026, baseline `3ec54b9`, F-023-T01. Card rendering and durable notification delivery remain F-023-T02/T03. This contract grants no new native network scope.

## Existing authority

The companion pairs over pinned HTTPS with a revocable, expiring read-only credential. `GET /api/approvals?limit=5` is already permitted; `POST /api/approvals/ID` is denied to that credential. Only an existing administrative/dashboard session or Telegram owner decision reaches `Store.decide`, which enforces expiry, idempotency, worker authority and executor authorization. A model verdict or a preview cannot execute an action.

## Decision path

Present at most five complete bounded pending cards in the companion, then offer **Review in dashboard**. Open only `http://127.0.0.1:<paired webPort>/dashboard/`, constructed from the saved pairing; no token, ticket, decision, tool argument or private content enters the URL. The browser uses its own existing dashboard session. If it is not signed in, the owner uses the supported trusted CLI `npm start -- open` sign-in path; the companion cannot mint a session or transfer its read credential. Review in dashboard is navigation, never an approval.

The button identifies this base's dashboard, not a remote Kaji address or a guaranteed exact-card deep link. The owner reviews the current pending card there and decides through the existing API. The dashboard and server remain authoritative if a card expires or Telegram/another browser decides it first. Edits return to the planner through existing behavior; no native in-place argument editing is introduced.

## Read-only card contract

Decode the actual bounded approval envelope: ID, matching envelope/card expiry, sortie/action IDs, tool, complete JSON arguments (including any diff/recipients), effect, Pattern, Sync Ratio/value/inputs, verdicts and reason. Render data as text, never executable markup. Fail the entire page visibly on malformed, duplicate, oversized or inconsistent cards; do not silently truncate argument content or keep an old actionable preview after a failed read. The server supplies the bounded page, and the UI labels its limit rather than implying all pending approvals are shown.

Show the remaining TTL and absolute Mac-local expiry. Expired cards become visibly expired locally without waiting for polling; never display a native approve/reject button. Polling reconciles cards decided elsewhere by replacing the complete page. Clear cards on connection/identity failure and local forget. Runtime identity is checked before the page is accepted. A countdown is a display aid; server time and `Store.decide` determine authority.

## Delivery and limits

T02 supplies the read-only polling surface. T03 adds durable generic approval notices through the existing inbox. Store commits the approval and one notice/identity link together; restart backfills older pending approvals once, preserving existing rowids and delivery UUIDs. The paged feed adds approval ID, expiry and a current pending flag; historical notices remain in the inbox. The companion validates that metadata, skips settled/expired notices while advancing the cursor, and uses existing checkpoint/OS-ID reconciliation for submission retries. Telegram skips these generic entries because its existing full card path owns delivery there. Polling a pending page alone is not durable notification delivery and OS acceptance does not prove a banner was seen.

Notification enable/re-enable starts at the current head, deliberately skipping older notices; the pending-card preview remains available. Catch-up reads up to five entries per refresh. A decision can race the server pending snapshot and OS submission, so a generic banner may be stale; it offers no approval authority and directs the owner to current NERV state. OS acceptance, checkpoint persistence and dismissal cannot be atomic: documented crash windows can repeat banners. Restored-history mismatch resets to the head with a warning, never replaying every old notice. No notification action decides a card or transfers a credential. Keychain, menu interaction, VoiceOver, banner and sleep behavior require explicit live Mac acceptance; compile/schema/HTTPS fixtures prove their named contracts only.

## Panels

Owner decision, 24 December 2026, F-011-T08: a small screen on the home Wi-Fi (a Mosaico) may read the status, decide cards and ask Misato. This is the separate explicit contract that the last section asks for. The companion's credential stays read-only.

**Off by default.** Only `"panel": {"port": 4320}` in `config.json` opens the listener (`src/panel-server.ts`), after a restart and with `native-init` done. It is NERV's only listener on the network, a server of its own that knows no admin token, session, companion, page or socket. It hangs up on an address outside 127/8, 10/8, 172.16/12 and 192.168/16. It takes TLS 1.2 with forward secrecy and authenticated encryption, because small boards have no 1.3; the other listeners are unchanged.

**Keys.** `nerv pair --panel NAME [--read-only | --queues --resume] [--host ADDRESS]` prints one line, `nerv1:<host>:<port>:<certificate sha256>:<ticket>`, good once and for two minutes. The panel pins the certificate and gets a key for 30 days with the invitation's scopes: `read`, `decide`, `ask`, and only when asked for by name `queues` (Pause and Stop) and `resume`. A panel paired before keeps what it had: a new invitation gives it more. `nerv clients` lists panels, `nerv revoke ID` withdraws one, a new invitation for the same name replaces its key. Panels have their own tables in `native-auth.sqlite`, whose schema version stays 1: an earlier version refuses a higher one, so an update rolled back could not start.

| Route | Answer |
|---|---|
| `POST /api/pairing/claim` `{"ticket"}`, optional `"name"`, `"page"` | 201 `{"token","expiresAt","scopes",…}` |
| `GET /api/panel` | `{"v":1,"approvals","queues":{"running","waiting","stopped","known"},"printer","printerState","usage","credit","ageMs","key":{"endsInS","soon"}}`; `soon` in the last five days; `known` false while NERV has not looked at its queues, just after a start: the numbers then say nothing |
| `GET /api/panel/approvals` | `{"cards":[{"id","version","title","text","canDecide","expiresInS"}]}`, at most 5 |
| `POST /api/panel/approvals/<id>` `{"version","decision":"approve" or "reject"}` | `{"ok":true}`; 409 changed, expired or decided; 403 dashboard only |
| `POST /api/panel/ask` `{"question"}`, up to 200 characters | `{"answer","sortie"}`, up to 300; 202 `{"thinking":true}` when Misato needs more than 18 seconds; 503 when she cannot. Queues and approvals are answered from NERV's numbers, without a sortie |
| `GET /api/panel/queues` | `{"queues":[{"queue","state","control","since","can"}],"order"}`: `order`, only for a panel that may order, is a number good for one order within a minute; `state` running, waiting or stopped; `control` null, paused or stopped, and `since` when; `can` what this panel may do now. `queues` is null when NERV does not know them, as just after a start |
| `POST /api/panel/queues/<1 to 8>` `{"action":"pause", "stop" or "resume","control","since","order"}`, the last three as shown | `{"ok":true}`; 409 the queue changed since, or the number was used, is another panel's or has ended; 400 without a number, from an older program |
| `GET /api/panel/answer` | the same for this panel's last question, for ten minutes after its answer; 404 without one |
| `POST /api/panel/stop` `{}` | `{"ok":true}`: this panel's own open question is stopped; 404 without one; 503 when it could not be, and then it goes on |

Everything else is 403. 401: pair again; 429: wait a minute; 503: NERV is busy, and after a decision, read the cards again. `printer` is null unless a print runs or is paused; `printerState` is null when no printer is set or it was not read yet; its `state` is `no-answer` when the printer is off or not on the network, because NERV cannot know which, and `unknown` when its base does not answer. A word a panel does not know counts as no reading. `{"ok":true}` says that the decision is recorded, not that its action succeeded: NERV's own notices say that.

**A panel's own page.** A panel may send its host name (1 to 40 letters, digits and hyphens) as `name` and `page` as exactly `http://<name>.local/nerv`. Anything else in the two is ignored and the panel still pairs. The signed-in owner's `GET /api/apps` then lists it in `panels`: `{"id","name","host","address"}`, `name` from the invitation. It leaves the list when the panel is withdrawn or its key ends. The link is plain HTTP to the device: NERV sends nothing with it, and the page opens it in a new tab without an opener or a referrer (F-011-T10).

**No blind yes.** `version` is a hash of the whole card and its end, compared again by the store in the same step as the decision. `canDecide` is false, and the server refuses, for Pattern Blue, a physical or irreversible effect, a tool that removes something, an action on another base, a request with text from outside, a tool that is not NERV's own, and any card the panel would not show whole: longer than 240 characters, with a hidden secret, a path of NERV's own data or invisible characters. A panel that cannot draw a character of a card must not offer the decision either. The ledger records `panel:<id>` as the source, which is never the owner's tap in Telegram, so a lane still turns on only there.

**A question** goes through Misato and the gate like any chat message, so what the gate grants without a card runs without one. It takes no slash commands, and its words never pause a print by themselves: a microphone hears more people than the owner. The panel may take back its own question while it is open, with the same `ask` right and nothing more: it names no sortie, so it never reaches another one (F-011-T18). NERV spears that question's sortie: its unused grants and its waiting cards end, the model call ends at once, the model is not asked again and no reply is recorded. No later question and no digest is told of its words. What already ran is not undone. The words were wrong, not the advice: a pilot consulted on them keeps its trust, which every other spear lowers. A question that this base had already passed to another main base goes on there; its answer is neither shown nor recorded here.

**Queues** (owner, 24 December 2026, F-011-T09): a panel may pause, stop and resume a queue. Resume starts work with no card and elsewhere needs the owner's session (F-268-T03), so it is a scope of its own, given at the invitation. Never from a panel: all queues at once, Remove, or bringing a removed queue back. The answer names no step, repository or agent. An order says the control and its time as the panel showed them, so one kept from before is refused after another resume and pause. A running queue has no such time, so each order also carries the number NERV gave that panel with its queues (F-011-T17): it is good once and for a minute, a refused order uses it up too, and a restart of NERV ends it. A panel whose program is from before still shows everything, and is told to update when it orders. Each change gives one line in the service log with the panel's id, and a Resume also one in the owner's inbox with the panel's name.

**Remaining risk.** Whoever holds the panel can press its buttons, so it decides only ordinary cards. A key copied from the panel works on the home network until it is withdrawn or ends. With `resume` it can start work that costs allowance, within the queue's own saved limits. A renewal needs the owner's new invitation (owner, 24 December 2026).

## Alternatives and reconsideration

Retain the established dashboard owner path now. Reject placing the administrative token in the app or URL, broadening paired credentials, or minting a web session from a read-only token: each would violate the existing authority boundary. A dedicated native write credential or one-shot decision capability needs a separate explicit security contract and owner authorization before implementation. Reconsider if dashboard navigation cannot meet observed owner needs; convenience alone cannot silently widen native scope.

Acceptance: inspect the existing read allowlist and write denial, exercise read-only API/Swift fixtures with T02, then verify actual UI separately. F-023 remains open until its complete delivery and owner-interaction requirements are met.
