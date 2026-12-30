# What the installed PWA keeps and queues offline, and how a base re-checks an offline approval (F-254-T01)

Status: **accepted**, 2026-12-30 (reviewed 2026-12-28; the owner's answer to question 1 is under it). Owner scope, 2026-12-21 (chat): "Everything, approvals too": with no base reachable the PWA (a) shows the last saved dashboard and views, (b) queues chat messages and notes, (c) queues approvals, which the owning base re-checks on reconnect. Builds: F-254-T02 (read cache), T03 (outbox), T04 (base re-check), T05 (approval queue on the phone), T06 (sync status), T07 (owner check on a phone in airplane mode). Related: F-163 (`base-addresses.md`: the switch to another base is only ever offered), F-004 (the shell cache, closed), `native-approvals.md` (decision authority).

Nothing here changes who may decide a card. The phone's session is the dashboard's session; an offline approval is a **request** that the base decides with the normal gate, never an approval by itself.

## 1. What is cached, where

Two stores, both under the PWA's own origin (one base; a switch to another base is another origin with its own stores, `base-addresses.md` §3).

| Store | Holds | Written by |
|---|---|---|
| Service worker (Angular `ngsw`, `web/ngsw-config.json`) | The app's own files only: the shell. Never an API answer, never `/api/alive` (`ngsw-bypass`). | The worker, as today |
| IndexedDB `nerv-offline`, store `views` | One record per view the owner opened: `{view, base, savedAt, etag, data}` where `data` is the view's last successful JSON answer, replaced whole | The page, after each successful read of an allow-listed view |
| IndexedDB `nerv-offline`, store `outbox` | Queued items (section 3) | The page, when a send cannot reach the base |
| IndexedDB `nerv-offline`, store `meta` | Schema version, the base id this database belongs to, last sync time | The page |

Why IndexedDB and not the worker's cache: the answers are JSON the page must read back, keyed by view, with an age; the worker cache has no query, no size accounting and no wipe by rule.

**Allow-list, not block-list.** A view is saved only when its entry in a small table in `src/` (T02) says so, with the fields it keeps. Kept: dashboard summary, queues and their state, the pending cards as the dashboard shows them (id, version, title, text, expiry), the conversation list and the last 50 messages of each conversation, notes, the bases list (already cached by F-163). Never kept: tokens, session identifiers, pairing tickets, the admin token, file contents or diffs of a tool call beyond what a card shows whole, secrets a card hides, terminal output, the inbox of other devices. A reply that carries a field outside its entry's list is stored without that field (fail closed, tested).

**Age and the offline mark.** Every saved view shows `savedAt` as an age ("saved 2 h ago") and an offline mark while the base is away. After 14 days a record is dropped on the next start: an old dashboard is worse than none. Total cap 20 MB; the oldest `savedAt` goes first. A card whose expiry has passed shows as expired locally and offers no decision, as in `native-approvals.md`.

**Away means not answering usefully.** Offline, a timeout (8 s), a network error, a 502/503/504 or a 429 each count as the base being away: the view shows its saved data and tries again by itself (backoff 5 s, 15 s, 45 s, then every 2 min while the app is open, and at once on the browser's `online` event or the app coming to the front). A 401/403 is not away (section 7). A 4xx other than those is a real answer and is shown. (Owner, 2026-12-22: a base that is busy and answers 503 left the Workshop empty.)

## 2. Data at rest on the phone

- **What an attacker with the unlocked phone gets** is what the owner already sees in the app: the saved views and the queue. The phone's lock screen and the browser's per-origin sandbox are the protection. No app-level encryption: a key stored beside the data in the same origin protects nothing against anyone who can read the origin, and a passphrase every time defeats the use. Accepted risk, cheap to revisit.
- **The sign-in is not in this database.** A browser's 30-day sign-in is a cookie no script reads and a half in `localStorage` ([browser sign-in](browser-sign-in.md), 2026-12-30). The installed app keeps its device credential in the origin's `localStorage` (`nerv.device`, F-118) and swaps it for a dashboard session of 12 h in the tab's `sessionStorage` (`web/src/session.ts`); a pasted admin token stays in memory. The outbox and the views hold none of them. So whoever has the unlocked phone can already act as the owner while a base answers: the saved views add what can be read with no base, not a new right.
- **When it is wiped.** A saved view stays readable after the session ends. `nerv-offline` is deleted whole on a sign-out, on a **revoked** pairing (the base answers 401 with `{"reason":"revoked"}`, which T04 adds; a plain 401 is an expired session and wipes nothing, section 7), on "forget this base", after 14 days with no sign-in or sync (checked at start), and by a "Clear offline data" control in settings. When the owner starts it and items wait in the queue, a confirmation names how many would be lost (a failed item can be exported as text first, T06).
- **Origins.** IndexedDB, `localStorage` and `sessionStorage` are per origin (host and port), so two bases share nothing. The service worker's cache holds the shell only, so it stays on sign-out.
- **Per-base database.** `meta.base` holds the base id; a page that finds another id (the origin now serves another base, or a restored backup) deletes the database before use.
- **Private reports.** A view that the dashboard marks private, and any card with a hidden secret, is not saved (`native-approvals.md`, "No blind yes"); offline it shows "not saved on this phone".
- **The browser may evict.** Request `navigator.storage.persist()` at install; if it is refused, the sync status (T06) says that the queue may be cleared by the browser, and the page never reports an item sent that it has not seen the base accept.
- Test data in Git is invented only.

## 3. The outbox

One record per item:

```
{ id, kind, base, target, createdAt, payload, state, attempts, lastError, answer }
```

- `id`: a client id, a random UUID (v4, `crypto.randomUUID()`), made when the user acts, **before** the first send attempt; never reused.
- `kind`: `message`, `note` or `approval`.
- `base`: the origin's base id at creation (always the serving base: that is the only session the page has).
- `target`: `message` → the conversation id; `note` → the note's id (a new note carries its own client id as id); `approval` → the card id.
- `payload`: `message` `{text}` (up to the existing message limit), `note` `{text}`, `approval` `{cardVersion, decision: "approve" | "reject", madeAt}`. `cardVersion` is the `version` hash the phone saved with the card (the hash of the whole card and its end, as in `native-approvals.md`, panels): the base compares it again in the same step as the decision.
- `state`: `pending`, `sending`, `sent` (the base accepted it), `refused` (the base answered with a final reason), `failed` (a final transport or contract error). Only `pending` and `sending` are replayed.
- `answer`: the base's reply body, kept until the user dismisses it, so the phone can show the confirmation or the reason.

Limits: at most 200 items and 64 KB each; at the cap a new item is refused with a visible message, never dropped silently. A `sent` or `refused` item is kept 7 days for the status list, then deleted. The page shows each queued message, note or approval as **pending**, in place, marked "not sent yet"; an approval is shown as "waiting for the base" and the card stays **undecided** in every view until the base confirms. The phone never shows an offline approval as done.

A write while the base is reachable goes straight through the same code path: the item is written to the outbox first and removed on the base's answer, so a crash between send and answer is the same case as an offline replay (and is what idempotency covers).

## 4. Replay: order and idempotency

- **When.** On the `online` event, on the app coming to the front, on the retry timer of section 1, and when the user taps "Send now" (T06). Not from a background sync in the first build: Background Sync is absent on iOS, so the app must work with it absent; it may be added as a bonus.
- **Order.** Items replay **one at a time, oldest first within a `target`**; different targets are independent, so a refused approval never blocks a message. One status table serves sections 1 and 4: a network error, a timeout, 408, 429, 502, 503 and 504 mean *away*: the pass stops and the item stays `pending`. 401 and 403 stop the pass and are handled by section 7. Any other 2xx or 4xx is a final answer and the pass moves on; any other 5xx is a failure that counts an attempt, stops the pass, and after 5 attempts marks the item `failed`.
- **Idempotency.** Every write carries the header `Idempotency-Key: <client id>` (and the same value in the body for approvals). The base stores, per `(client id)`, the **first** final answer (status and body) in a small SQLite table written in the same transaction as the effect, and returns that stored answer to every repeat. So a replay after a lost response, a double tap, a retry on two tabs or a crash never doubles a message, a note or an approval. The table is `offline_keys` (T03 creates it for messages and notes, T04 uses it for approvals): `client_id`, payload hash, card or target id, status, body, `created_at`. **Refusals are written too**, in their own transaction (a refusal has no effect to share one with), so a repeated refused approval returns the same refusal. Stored answers are kept 30 days, longer than the 7-day phone retention, and no card lives that long; a repeat after that is refused as `too_old`, not applied. A client id used with a different payload hash is refused (`id_reuse`, 409).
- **A message is accepted before it is answered.** Today `POST /api/chat` answers only when Misato has finished, which can take minutes, and it cancels the request when the page goes away. With the 8 s limit of section 1 every slow answer would count as "away" and be sent again while the first still runs. So the outbox sends to a route of its own (T03): the base writes the client id, the payload hash and the state `accepted` first, answers 202 at once, and then starts the request; Misato's answer comes with the conversation, as on any other page. A repeat of an `accepted` id gets the same 202 and starts nothing, and a page that closes cancels nothing. After a restart an `accepted` message that never started is started once; one that had started is not run again, and the conversation says that it was cut off.
- **Two tabs.** The page takes a Web Lock (`navigator.locks`, name `nerv-outbox`) for a replay pass; without Locks it falls back to the idempotency key alone, which is already safe.
- **Offline notes** are applied with the client id as their id: creating the same note twice is one note. An edit of an existing note carries the version it was made on and follows the same stale rule as a card (refused `changed`, not silently merged); the first build queues new notes and appends only.
- **Messages** are accepted in order per conversation; the base stamps its own receipt time and keeps `createdAt` from the phone as the displayed "written at", clearly marked as the phone's clock and never used for authority or ordering across items.

## 5. The approval re-check contract (T04)

A queued approval is `POST /api/approvals/<card id>/offline` (name for T04 to settle) with `Idempotency-Key`, body `{clientId, cardVersion, decision, madeAt}`, over the owner's normal dashboard session. The base never trusts the phone's timestamp or its view of the card.

The base applies it **only if all hold, checked in this order, in one transaction with `Store.decide`**:

1. **Known and unrepeated.** The client id is not already answered (a repeat returns the stored answer, nothing else runs). The card id exists on this base (else `unknown_card`).
2. **State.** The card is still pending (else `already_decided`, naming who or which path decided it when that is not private: "decided in Telegram").
3. **Expiry, by the base's clock, at replay time.** The card's expiry has not passed (else `expired`). An approval tapped offline before the expiry but replayed after it is **refused**: authority is the base's now, not the phone's `madeAt`. A card lives one hour today (`approvalTtlMs` in `src/ledger.ts`), some much less, so most cards of a longer time offline come back as `expired`: that is owner question 1.
4. **Version.** `cardVersion` equals the card's current version hash (else `changed`). The version covers the whole card, its arguments and its end, so an edited or re-planned card never takes an earlier yes.
5. **Authority and gate.** The session is a full dashboard session with the right to decide (else `session`, section 7), and the normal gate runs: worker authority, executor authorization, and the card's `canDecide`-class limits (Pattern Blue, a physical or irreversible effect, a removal tool, an action on another base, text from outside, a card not shown whole). A card the gate would refuse on the dashboard is refused here with `not_allowed`; there is no offline-only path around the gate. The same `canDecide` function (the one the panel route uses) runs on the base at replay, from the **current** card, not from what the phone saved. The phone saves `canDecide` with each card and offers no offline decision when it was false; a card not shown whole (over 240 characters, a hidden secret, an own-data path, invisible characters) is never saved for offline use, so it can never be queued. Version, state and expiry (steps 2 to 4) are **re-read inside the `Store.decide` transaction**, so a decision made meanwhile in Telegram or the dashboard wins and the replay gets `already_decided`. **Signature:** the proof that the phone saw this exact card is the version hash, which is a function of the base's own card and cannot be made by the phone without having read it; no new signing key is introduced. The request's authority is the session, not the hash.

On success the ledger records the decision as it does for a dashboard decision, with the source `phone-offline` and the client id, so the owner can tell it from a live tap. The answer is `{"ok": true, "state": "applied"}` and `{"ok": true}` means, as for panels, that the decision is recorded, not that its action succeeded.

A refusal is `409` (or `403` for `session`/`not_allowed`) with `{"ok": false, "reason": "<code>", "text": "<plain sentence>"}`; codes: `changed`, `expired`, `already_decided`, `unknown_card`, `not_allowed`, `session`, `too_old`, `id_reuse`. The phone stores it in the item's `answer`, marks the item `refused` and **tells the owner with the reason** ("not applied: the card changed while you were offline; review it again"); the card comes back in the views as the base now has it. A refused approval is never retried and never silently dropped; the owner decides again on the fresh card. `text` is written by the base in plain and Eva voices, Italian and English (T06 owns strings).

Reject is queued and checked by the same rules, for simplicity: a stale reject is shown as refused too, with the card as it is now; the card then stays pending (or as decided elsewhere) until the owner decides again.

`madeAt` and `createdAt` come from the phone's clock: the base stores them as untrusted display text, refuses a value in the future beyond 5 minutes (`bad_time`, 400), and never uses them for expiry, order or authority.

## 6. Which base a queued item goes to (F-163)

The page has one session: with the base it was loaded from. Rule: **an item replays to the base it was made on (`base`), through that origin, and to no other.** F-163's switcher only offers a switch and moves the page to another origin, whose database is separate and whose session is separate (`base-addresses.md` §3); no queue, token or session crosses.

- The item's `target` belongs to the base it was made on: a card shown by that base is that base's card, and a conversation opened there is its conversation. "The base that owns the card or conversation" is therefore that base, and the item carries `base` so the replay can check it.
- **If the base is off and the owner switches to another one**, the items stay in the old origin's database, listed as "waiting for NERV-01" in the old origin's app and **not** sent to the new base. They replay when the owner opens the old origin with that base on. The new base's own app shows its own queue. This is a deliberate limit: moving an item between bases would carry a decision across origins and needs the receiving base to forward an approval to the owner base, which `native-approvals.md` ("an action on another base") and the Kaji boundary do not allow without their own security contract. Not designed here.
- **A card from another base** that this base shows (a view of an `approvals` list that includes remote cards) is **not queueable offline**: the decision button offers "decide when online". The card still shows, labelled "decide on its base". Messages to a conversation that another base owns are **not queueable by default** ("send when online"). T03 may enable them only after a test proves the base-to-base relay keeps the idempotency key, so a replay never doubles there.
- Offline approvals are never auto-redirected to a fallback base: the only automatic thing F-163 allows is the offer, and an automatic hand-off would break "never switches by itself" (owner, 2026-12-21).

## 7. Session or token expiry while offline

- The session is the 12 h dashboard session of section 2; the installed app gets a new one from its device credential, as today. While offline nothing is checked; the queue is written under the phone's local belief that the user is signed in.
- At replay, a `401` means the session ended: the page asks once for a new session with the device credential; without one the pass **stops, the queue is kept untouched** (nothing is `failed`), and the page shows "Sign in to send N waiting items" with the base's normal sign-in. After a sign-in the pass resumes. Items made before the sign-in are sent under the new session; a different **user** is not possible (single owner), but a different **base identity** is checked by `meta.base` (section 2).
- An approval whose card expired during that time is refused `expired` after the sign-in, as in section 5; the owner is told. A `403` with a session that may read but not decide is `session`: the approval item is `refused`, messages stay.
- The paired companion's read-only credential and a panel's key are **never** used to replay; they cannot decide (`native-approvals.md`). The PWA's replay uses the dashboard session only.
- Revocation (the base revoked this device) answers 401 with `reason: "revoked"`; only that wipes the database, after the confirmation in section 2, since the queue is lost. An expired session never wipes anything.

## 8. Tests the builds owe (for T02 to T05)

Across the join, not per side: a phone outbox replayed twice against a real base stores one item; a stale approval is refused with each reason and the phone shows it; a repeat after a lost reply returns the first answer; expiry judged by the base clock when the phone's clock is wrong; a reply with an unlisted field is stored without it; sign-out deletes the database; 401 keeps the queue; a base id mismatch wipes it; an item never goes to another base. Browser tests run in CI only; the owner's airplane-mode check is T07.

## Open questions for the owner

1. 🧑 A card lives one hour. Tapped offline and sent later than that, its yes is refused and the owner taps again on a new card. Is that right (proposed: yes, since a card says what is true when it is made), or should some cards wait longer, and which? F-254-T08 asks it; T04 and T05 wait for the answer, the saved views and the message queue (T02, T03) do not. **Answered** 2026-12-30 in chat, "groups 1 and 2 ok": one hour, for every card.

Assumptions, each cheap to undo, to be confirmed in T07: 14-day view retention and 7-day sent-item retention; no app-level encryption at rest; offline queue stays with the origin it was made on (no move between bases); a stale approval is refused whole, never partly applied; remote-owned cards are not decidable offline.

## Review

Reviewed in a fresh context (design reviewer, 2026-12-28): one blocker pair (the gate source and the in-transaction re-read, section 5) and eleven smaller findings; all are written in above: `canDecide` at replay from the current card, re-read in the `Store.decide` transaction, `offline_keys` with payload hash and stored refusals, one status table, an explicit `revoked` reason so an expired session never wipes, an inactivity wipe and a clear control, the host-name assumption, remote conversations not queueable by default, labelled remote cards, and untrusted phone clocks.

Second review, 2026-12-28, against the code: the note said that the session is a cookie (there is none; sections 2 and 7), let a slow chat answer count as "away" and be sent twice (section 4), and did not say that a card lives one hour (section 5 and the owner question). All three are written in.
