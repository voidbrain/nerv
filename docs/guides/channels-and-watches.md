# Channels, Dashboard, and Proactive Watches

## Dashboard

`nerv open dashboard` opens **http://127.0.0.1:4317/dashboard/** signed in. `nerv open` opens Home (`/`) and `nerv open full` the full dashboard (`/full`) the same way. They open in the default browser; on a Mac, `nerv open chrome`, `firefox`, `safari` or `edge` opens that one, also with a page (`nerv open full firefox`). `--print` prints the address instead of opening it.

The browser then stays signed in for 30 days from its last use: a new tab, a bookmark or the typed address just opens. **Settings → Signed-in browsers** has Sign out, for all tabs of this browser, and Revoke for the others; `nerv devices` lists them and `nerv devices revoke NAME` ends one, `nerv sessions revoke` all. Each address (this computer's own, its Tailscale name) signs in by itself. How it is kept and what it exposes: [browser sign-in](../decisions/browser-sign-in.md). Demo data only loads when opened from disk or with `?demo`.

`nerv open --phone` prints a one-use pairing code (`XXXX-XXXX`, 5 minutes) for a phone. `POST /api/device/pair` with `{code, name}` swaps it once for a device credential that the phone sends as its bearer: same powers as a dashboard session, stored only as a hash in `devices.json` (mode 0600), lapsing after 90 days without use, revocable per device (`GET`/`DELETE /api/devices`: admin token, dashboard session or a paired device; pairing codes are minted by the CLI or a dashboard session, never by a paired device) and ended by rotating the admin token. Failed codes are limited to 5 a minute per client; 20 a minute in all lock pairing for a minute, doubling up to an hour and back to a minute after an equally long quiet period. Pending pairing and login codes end when the admin token rotates, and both code exchanges take `Content-Type: application/json` only (415 otherwise).

On the phone, type the code into the sign-in box of the installed workspace or dashboard (Home Screen app). It keeps the device credential in the browser's storage for this address (on iOS each Home Screen app has its own; on Android and desktop it is shared with the browser) and signs itself in on every later launch until the device is revoked, lapses or the admin token rotates; it then says the pairing ended and asks for a new code. A browser tab refuses a pairing code: there, use `nerv open` or the access token. A full device list (10) refuses pairing with 409 before the code is spent, so the same code works after a revoke.

**As a QR:** `nerv open --phone --qr` (or **Settings → Pair a device**) prints a QR next to the code, valid 10 minutes. It holds the dashboard's address with the code in the URL fragment (`/dashboard/#pair=XXXX-XXXX&until=…`), which a browser never sends to the server, so it is not logged or kept in a referrer. The address is `--url https://NAME.TAILNET.ts.net`, else `"phone": {"url": "https://NAME.TAILNET.ts.net"}` in `config.json`, else this machine's tailnet name from `tailscale status` (where `tailscale serve` answers, with its port when not 443; looked up at most once a minute). Settings opened at a tailnet address uses that address; opened at `127.0.0.1` (`nerv open dashboard`), the server puts the same phone address in the QR, and only when it has none keeps `127.0.0.1` and says how to set one. iOS opens a scanned link in Safari, never in the installed app: Safari shows the code and the steps (Share → Add to Home Screen, open NERV from the Home Screen, type the code) until it expires, never pairs and never spends it. The page clears the fragment as soon as it reads it, so Add to Home Screen saves the plain address and the installed app keeps no code.

A dashboard session can mint pairing codes (Settings → Pair a device), so a device paired from a session outlives it: after `nerv sessions revoke`, also check `nerv devices` and revoke anything you don't recognise (or rotate the admin token).

`nerv devices` lists the paired devices with name, ID, pairing day, last use and when each lapses; `nerv devices revoke NAME` (any case) or `nerv devices revoke ID` ends one (two devices with the same name need the ID). The dashboard's **Settings** shows the same list, marks *this device* and has a **Revoke** button per device. A revoked device is refused (401) on its next request and shows that its pairing ended. A device paired from a browser tab before tabs refused pairing codes shows as `Mac · dashboard app` (or the kind of computer) with an old last use: revoke it.

- **Sorties & search:** `/` filters loaded sorties; **Load older sorties** pages history in chunks of 50 (`GET /api/sorties`).
- **Approvals:** `a` approves once and `r` rejects in two presses (`Esc` cancels). **Spear this sortie** stands down cards and revokes unused grants.
- **Reminders & Memory:** edit/cancel pending reminders (`PATCH`/`DELETE /api/reminders/ID`), manage Lilith facts, and reload `config.json` from the Health panel.
- **Health → Run doctor:** asks the service (`GET /api/doctor`, the same checks as `nerv doctor`) and shows the answer under the button until the next run, with a pointer line from Maya in Comms. It reports *all checks pass* or each problem: the scheduler (nervous) or brain process down, the brain not answering the model check, SQLite `PRAGMA quick_check` not `ok`, the running service's commit differing from the checkout's HEAD, every degraded reason (a model route down, Instrumentality, remote endpoints) and a fleet file it cannot read. It also lists the revision, the schema version and pending reminders, and the update status. An unreachable service or an ended session (401) is said as such; nothing is shown as passed. The demo page (`?demo`) has no service and says it checked nothing.
- **Misato's Apt in the flow:** lit (yellow) when the sortie went through your decision; a sortie that never needed you leaves it unlit like the other steps it did not visit. Skipped (dashed) marks only advice that was not asked for and the middle steps of a sortie forwarded to the main base.
- **Models & Battery:** share one panel with tabs; Battery pages recorded model accounting and estimated cost snapshots.

## Telegram (Aoba)

Aoba uses outgoing HTTPS polling only (no open ports). Note that Telegram bot chats are not end-to-end encrypted on Telegram's servers.

1. Create a bot with **@BotFather** (`/newbot`).
2. Save the token privately: `nerv telegram token`.
3. Send `/start` to your bot, then run `nerv telegram link` (or `nerv telegram link --relink`).
4. Restart the service (`Aoba (Telegram): linked, listening.`).

- Messages older than 10 minutes are ignored (asks you to resend). Approvals arrive with single-execution **Approve once** / **Reject** buttons and clean up buttons when decided elsewhere.
- `/status`, `/status BASE`, and `/help` answer from recorded state before planning.
- If `fetch failed` occurs behind a corporate/system CA while `curl` works, reinstall the service (`nerv service install`) so Node runs with `--use-system-ca`.
- **Map & routing visibility:** Midori shows recent Bot API checks separately from route checks (`via main`, `local fallback`, `local channel`, `unavailable`, `unknown`).
- **Shared delivery state (F-124-T01):** each inbox item keeps one row per channel in `delivery_channels` (`telegram`, `push`) with when it was sent, when it last failed and why, and when it was opened there; Telegram and Web Push both write it, so either channel reads what the other did. A push counts as sent when the push service accepted it for at least one device, which is not yet delivery on the phone.
- **Push first, Telegram as fallback (F-004-T09, owner decision 2026-11-25):** with a phone subscribed to push, a reminder that falls due goes to the phone first. Telegram sends it only when the push fails (every device refused it, an expired subscription included), or when it is not opened on the phone within 10 minutes. Opened means tapped: the dashboard's service worker sends the push's one-off receipt to `POST /api/push/opened` (no bearer; the receipt, carried only in the encrypted push, is the credential and marks that one push opened). Because iOS may drop that request, the notification's data or the click event (B-170), the tap also opens `/dashboard/?opened=<receipt>` and the dashboard page reports it, and on opening it reports every push the worker showed whose notification is no longer in Notification Centre (tapped or removed by the owner); one still shown never counts. The service log names the route of each report (`push: opened via worker|page: recorded`). A delivered reminder can be marked done in the dashboard's Coming up (`POST /api/reminders/<id>/done`, signed in), which also keeps it off Telegram. A push service's 201, a notification shown or one read on the lock screen without a tap is not delivery; an item read in the app or a cancelled reminder never falls back. Read in the app (B-149) means a workspace inbox row was at least half on screen, or the dashboard's brief box was opened, in a visible page (a newer brief arrives closed): the page calls `POST /api/inbox/<id>/read` (signed in; the first read is kept, an unknown item answers 404). With no device subscribed, Telegram sends at once as before. Each fallback is claimed in the store before it is sent, so a late receipt or a second pass never sends it twice; a Telegram send that failed is retried. Owner decision 2026-11-25 (at least once): a claim NERV stopped in the middle of is offered again after a 2-minute lease, so a crash at the wrong moment can cause one duplicate rather than a lost copy. Since F-133 the same order applies to brief-kind inbox items: the morning brief, and the update, watch and session-limit notices that share the kind and are sent at once (notice levels, below). Their push shows the first line as the title and a short cut of the rest (the full text is in the app's inbox); a tap, or reading it in the app, keeps it off Telegram, and an untapped one reaches Telegram once, with its own text, after 10 minutes. Two exceptions go to Telegram at once: the notices an automatic update writes just before it stops NERV ("Applying update …", "Update … started: NERV stops …"), since the push leaves only after the write and the service may be gone by then; and a brief whose push could not be dispatched at all (recorded as a failed push and logged). Approvals, replies and chat stay on Telegram until the app has two-way chat (F-124-T04). Quiet hours are unchanged: watch quiet hours hold a notice before it becomes an inbox item, so neither channel sees it, and due reminders were never held. The workspace app registers `workspace-sw.js`, which runs Angular's `ngsw-worker.js` and posts the same receipt on a tap.
- **Notice levels (F-249-T02, owner decision 2026-12-22):** each notice NERV sends unasked is important, info or debug ([the list](../design/telegram-notice-levels.md)). Important ones go out at once, push first as above. Info and debug go to neither the phone nor Telegram one by one. The daily digest tells the info ones, one line each, on Telegram only, never pushed; a line over 1,000 characters is cut and says the rest is in the inbox; debug stays in the inbox. The digest goes out at the brief's time; with the brief off, when quiet hours end, else at 08:00. If NERV was down then, it goes out when NERV is back; a day with nothing to tell sends nothing. If the digest fails for a whole day (`config.json` cannot be read, for example), one important notice says so and Health shows it until it works. Every notice is in the inbox and on the dashboard as soon as it is written. The Mac menu bar app shows no banner for a notice held this way, nor for the digest.
- **Quiet hours (F-249-T03, owner decision 2026-12-23):** in `watch.quietHours` only these reach Telegram or the phone: your reminders and timers, a possible attack, an alarm at level bad, and "NERV is down". Every other notice and every card waits, and is in the inbox at once. When the quiet hours end you get one message with what is still unread, then the cards that still wait; their time counts from then. If you write to NERV at night, its answer and a card from your request come at once.
  - Change what is sent at once in any NERV chat: `/notices important|info|all`, or `/notifiche importanti|informative|tutte`; `/notices` alone shows the setting. It is `"notices": {"telegramLevel": "important"}` in `config.json` (the default), and applies to notices written from then on.
  - Approval cards, reminders, timers and the morning brief are sent as before at every setting. A notice with no level is sent at once.
- **Which subscriptions Health counts (B-183):** Health's Phone push line and the base card count devices as Settings → Paired devices lists them: subscriptions a paired device made. The others (a browser signed in with `nerv open`, or one an earlier install of the app left) are named apart, "1 device · 1 unpaired subscription", because they still get every push. When a paired device subscribes, unpaired subscriptions on the same kind of device (the first word in the user agent's parentheses: iPhone, iPad, Macintosh, …) are removed as leftovers; a Mac browser stays when the phone subscribes. A phone subscribed before it was paired stays unpaired until it subscribes again: in the app, Settings → Notifications, Turn off, then Enable notifications. To drop a browser's subscription, turn notifications off in that browser.

## Gmail

NERV reaches the owner's mailbox through the Gmail API with the owner's own Google OAuth client (a Desktop app client from Google Cloud Console).

- `nerv gmail connect --client-file FILE` asks Google for read-only access in the browser (a one-time listener on 127.0.0.1 receives the answer) and keeps the client and refresh token in `~/.nerv/gmail-credentials.json` (mode 600), never in `config.json`, Git or a log. `--compose` adds drafting and sending; a draft still needs an Orange approval (Blue when the same request read mail first) and sending a Blue one. Reconnecting revokes the grant it replaces.
- `nerv gmail status` says whether Gmail is connected and with which access; `nerv gmail disconnect` removes the credential and asks Google to revoke it. The running service picks up each change without a restart.
- Mail is outside data: search and read results are marked tainted and never become instructions.

## Hyuga's daily brief & base chronicle

- Add `"brief": {"at": "08:00"}` in `config.json` (or ask Misato: *"brief at 8:30"*, *"turn the brief off"*) for a once-daily ledger-built summary delivered to the inbox, Telegram, dashboard Debrief, and companion. Run on demand with `nerv brief`.
- `nerv chronicle` (or `chronicle 365`) prints daily milestone history from SQLite and the signed registry: base enrollments/revocations, Kaji outages (>90 s), route outages (>1 min), pilot stage promotions, and first remote actions.

## Proactive watches (Hyuga)

Add an optional `watch` block to `config.json` (`serve` re-reads it every minute):

```json
{
  "watch": {
    "triggers": [
      {
        "id": "morning-check",
        "request": "Read my pending reminders and give me a short summary.",
        "schedule": { "at": "08:00" },
        "maxActions": 1,
        "maxSteps": 3
      }
    ],
    "quietHours": { "from": "22:00", "until": "07:00" }
  }
}
```

- **Schedules:** `{"at": "HH:MM"}`, `{"everyMinutes": 1..1440}`, or `{"event": "sortie.failed" | "sortie.done"}` (max 20 triggers, 20 pending attempts). A daily `{"at": …}` watch that was missed still runs once, at any minute later the same day, as NERV comes back; a heartbeat's missed buckets are not replayed.
- **Budgets & stages:** `maxActions` and `maxSteps` (1–6, actions ≤ steps) reserve durably across restarts. Planning uses the local route only. Optional `"pilot": "id"` binds a pilot; non-Production watches are read-only.
- **Which base runs them (F-256-T03):** only the active main base admits watches and the owner's schedules. Watches written in the `config.json` of a base that is not the main one stop running. After a takeover the new main base runs the watches in its own `config.json`, not the old base's; schedules live in the database and go on. A NERV with one base is not affected.
- **Quiet hours:** `from` (inclusive) to `until` (exclusive, midnight-crossing supported) defer new watch briefs and notifications while keeping existing inbox items and due reminders active.
