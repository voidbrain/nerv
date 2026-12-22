# The app contract: how NERV starts, checks, stops and updates an app (F-265-T02)

Status: **proposed 2026-12-22**, waits for its security review. Nothing is built yet.

The owner decided on 2026-12-22, in chat ("launcher ok. can save some space and equal h tho", on the [approved drawing](../design/F-265/README.md)): Hobo is always on; the others stop after 30 minutes without use; each card has an Update button when a newer version exists; only OpenBando opens on the phone. The rest of this page is the agent's design under those decisions.

This page is for two readers: NERV's own steps F-265-T03 to F-265-T08, and each app's project, which does its part in its own backlog. NERV's steps are built with an invented stand-in app and wait for no project.

## How each app starts today

Read in the repositories' `origin/main` and in this Mac's launchd files on 2026-12-22. No service was started or stopped.

| App | Start today | Address | What the contract still needs |
|---|---|---|---|
| Hobo | `npm run service -- install`, on its main since hobo#123: a launchd service with its own copy in `~/.hobo/app`. On this Mac it is not loaded yet | 127.0.0.1:4330 | `app.json`, the health answer (hobo:F-038-T01), an update command that needs no checkout |
| Clay | `npm run clay:open -- <file>` builds, then serves one file until Ctrl-C | 127.0.0.1:4310 | An installed copy and a first page (clay:F-022) |
| Blueprints | `npm run page -- <data folder>` after `npm run build:web` | 127.0.0.1:4320 | An installed copy on its new port (blueprints:F-028) |
| FPVBuddy, the page | `ng serve`, with invented data | localhost:4200 | Real data and an installed copy (fpvbuddy:F-114) |
| FPVBuddy, the tools for NERV | launchd service `com.voidbrain.fpvbuddy-mcp`, always on, run from the checkout's `dist` | port 8787 | Nothing: it is not an app of this page. NERV never starts or stops it here |
| Bricks' catalogue | `ng serve catalogue` | localhost:4200 | An installed copy (bricks:F-088) |
| OpenBando | A public website | https | Nothing to start |
| Blocks | Nothing: packages that other projects import | none | No card |
| Grover | Not built yet; its hub is meant for a Raspberry Pi | none | A card once it exists |

## The parts of an installed app

An app `<id>` (lower-case letters, digits and dashes) has:

- **A built copy** in `~/.<id>/app`, never a checkout: a branch switch or `npm ci` must not reach a running app. Its data is somewhere else (`~/.<id>/data`, or the folder the owner named at the install).
- **A launchd file.** Its label is exactly `com.voidbrain.<id>`, so no app can claim NERV's, the Coordinator's or a tools service's label.
  - *Always on* (Hobo): `~/Library/LaunchAgents/com.voidbrain.<id>.plist`, `RunAtLoad` and `KeepAlive` true. It starts at login.
  - *On demand*: `~/.<id>/agent.plist`, `RunAtLoad` true and no `KeepAlive`. launchd reads only `LaunchAgents` at login, so it does not start by itself; after a crash it stays off instead of restarting in a loop.
- **A file that says what it is**, `~/.<id>/app/app.json`:

```json
{
  "contract": 1,
  "id": "stand-in",
  "name": "Stand-in",
  "icon": "🧪",
  "what": { "en": "An invented app for tests", "it": "Un'app inventata per le prove" },
  "version": "1.2.0",
  "source": { "checkout": "/Users/me/Projects/stand-in", "commit": "0123456789abcdef0123456789abcdef01234567" },
  "address": "http://127.0.0.1:4390",
  "runs": "on-demand",
  "update": "update.mjs"
}
```

- `runs` is `on-demand` or `always`. `update` is a file inside the installed copy, or absent when the app has no update of its own. An unknown field, a missing one or another `contract` number is refused, with the field named.
- **A health answer**: `GET /app/health` on its address, without a sign-in, `Cache-Control: no-store` and no CORS header:

```json
{ "app": "stand-in", "version": "1.2.0", "lastUse": "2026-12-22T14:00:00.000Z", "busy": false }
```

It holds nothing else: no data, folder, name or key.

- `lastUse` is the last request that a person's page or a tool made. The health question itself never counts. An open page counts: it pings its own app once a minute while it is open, also in a background tab. At the start, `lastUse` is the start time.
- `busy` is true while stopping would lose something: an unsaved edit, an upload, a running export.

What each app promises:

- It listens on 127.0.0.1 only, on its own port, and answers only a loopback `Host`. The process launchd starts is the one that listens, not a child of it.
- On SIGTERM it finishes the write in hand, closes its data and ends within 20 seconds; after that launchd kills it.
- An install or update never deletes or changes the owner's data without a snapshot taken first, and an update that does not answer puts the previous version back. Hobo's installer is the model.
- An uninstall leaves the data.

## Ports

One port per app, fixed, so a bookmark keeps working. A new app takes the next free ten and adds its line here first.

| Port | Whose |
|---|---|
| 4310 | Clay |
| 4317, 4318, 4319, 4320 | NERV: service, development page, native companion, the line between bases (on the tailnet address) |
| 4330 | Hobo |
| 4340 | Blueprints (4320 today) |
| 4350 | FPVBuddy's page |
| 4360 | Bricks' catalogue |
| 4390 | The stand-in app of the tests |
| 4200 | Development servers only; never an installed app |
| 8787 | FPVBuddy's tools service |

## Safety rules

**Who may register.** Only the owner, at a terminal on this Mac: `nerv apps add <id>`. It reads `~/.<id>/app/app.json` and the launchd file, prints in words what will run, where and how long, and asks for a yes. A website is `nerv apps add-site <id> --name <name> --url https://…`. No page, message, tool, model, coding job or other base can register an app.

**What a start may be.** Never text from a page, a message or the app's page. NERV runs two fixed programs, `/bin/launchctl` and `/usr/sbin/lsof`, with separate arguments and no shell, and only for a registered id. The launchd file must hold up at registration:

- Its program is a Node binary by absolute path, followed by one file inside `~/.<id>/app`. No shell, `env`, `osascript` or other program, and no Node flag before that file.
- Only these keys: `Label`, `ProgramArguments`, `WorkingDirectory`, `EnvironmentVariables`, `RunAtLoad`, `KeepAlive`, `StandardOutPath`, `StandardErrorPath`, `Umask`, `ThrottleInterval`, `ExitTimeOut`, `ProcessType`.
- No `NODE_OPTIONS`, `NODE_PATH` or `DYLD_*` variable. `add` prints the names of the variables and never their values, which can be keys.
- The file, the app's folder and their parents belong to the owner, are not writable by others, and are not links to somewhere else.

**What is pinned.** Registration keeps a fingerprint of the launchd file and of every field of `app.json` except `version` and `source.commit`. When it no longer matches, the app shows "Changed: register it again" and nothing starts, as a changed tool description does today. After an Update that NERV ran itself, only `version` and `source.commit` may differ. Limit: the app's own code is not pinned. A program that can already write in the owner's home folder can change it; this rule catches drift and mistakes, not that program. A sandboxed coding job writes only in its own worktree.

**Who may start, stop or update.** The signed-in owner, by a tap: the same sign-in the modules switches need (the owner's browser, a paired phone or the base's own token). The bearer travels in a header, so another site's page cannot send it. The request carries the app's id and nothing else. The native companion, another base, a coding job and Misato cannot; Misato opening an app is F-265-T09, with an approval card. NERV itself does one thing without a tap: the idle stop.

**What is written down.** Each start, stop and update gives one line in the service log: the app, what was asked, whether a tap or the idle stop asked, and the result. NERV has no durable log for the owner's own taps today; the switches do not have one either. F-265-T04 does not invent one.

**No new address.** NERV never runs `tailscale serve` for an app and never passes an app's page through itself. The app's page is on another port, so it cannot read NERV's page or its sign-in; the link carries no token and opens without a referrer or an opener.

## The states and what proves them

NERV asks three questions when the page asks for the list, not in the background: is the label loaded in launchd and with which process; which process listens on the port; what does `/app/health` say within 2 seconds.

| State on the card | Proof |
|---|---|
| Not installed | No `app.json` |
| Changed | The fingerprint differs. A running one can still be stopped |
| Off | Label not loaded, or loaded without a process; nothing listens on the port |
| Starting | Loaded, started by NERV less than 60 seconds ago, no right answer yet |
| Running | Loaded, **its** process listens on the port, and health names this id |
| Not answering | Loaded with a process, and not Running or Starting. Stop is offered |
| Runs outside NERV | Label not loaded, but the port's health names this id (a copy started in a terminal). Open works; no Stop, no Update |
| Port in use | Another program listens on the port. The card names it. No Open, no Start |
| Online | A website: a link, never checked, so the word means only "on the web" |

"Needs an update" is a mark on top of Off or Running and takes the badge; the muted line then says whether it runs. It shows when `source.commit` is an ancestor of the checkout's `origin/main` as last fetched and not equal to it. NERV fetches nothing for this. If the checkout is missing or the commit is unknown to it, the card says nothing about updates.

**A port already in use.** NERV checks before the start. It never ends the other program, never takes another port and never opens the page: the owner would see another program under the app's name. The card says "Port 4310 is used by <program>". NERV and the app's own bind can still race; then the app ends, and the state is Off or Port in use, never Running, because Running needs the app's own process on the port.

**What "stopped" proves.** Stop is `launchctl bootout` of the label. NERV says "Off" only after launchd no longer lists the label and nothing listens on the port, both within 30 seconds. That proves that the program launchd started has ended and that the address no longer answers. It does not prove that:

- a copy started elsewhere is gone: if the port still answers, the card says "Runs outside NERV" or "Port in use", not Off;
- the last edit was saved: that is the app's promise on SIGTERM, tested in its own project;
- it stays off: an always-on app comes back at the next login, and its card says so after a Stop.

While `busy` is true the page asks once more before a Stop: "Clay has something unsaved. Stop anyway?"

**Start.** Port and fingerprint checked; a label left loaded without a process is booted out first; then `launchctl bootstrap gui/<uid> <file>`. NERV answers at once and the page asks for the state each second. A second tap while it starts does nothing. After 60 seconds without the right answer the card says "Did not start" and names the log file; NERV leaves the process for the owner to stop.

**Idle stop.** Once a minute, for running on-demand apps only: stop when `lastUse` is older than the app's time (30 minutes unless the owner set another) and `busy` is false. If health does not answer or `lastUse` is missing or in the future, the app is left running. The time comes from the app, so a NERV restart changes nothing. "Runs outside NERV" is never stopped. After the Mac slept, the first check only looks and the next one may stop, so an open page can ping first.

**Update.** NERV runs `<node> ~/.<id>/app/<update file>` as the owner, no shell, no arguments, with `HOME`, `PATH` (the Node folder and the system's) and `LANG` only, and at most 15 minutes. One update at a time. The command builds `origin/main` in a temporary folder of its own; it never pulls, switches or builds in the owner's checkout. An app that was off is off again afterwards. This runs new code from the project's `main`, with its packages: that is what the owner's tap agrees to, and the button says "Update".

## The phone

A page on another device cannot reach 127.0.0.1 of the Mac. So Open shows on every device for a website, and for an app on the Mac only when NERV's page itself is open at a loopback address (`http://127.0.0.1:4317`). Limit: on the Mac, NERV opened by its tailnet name looks like another device; the page note then says to open NERV at its local address. Stop and Update work everywhere the owner is signed in.

## Rejected

- **NERV starts the app as its own child.** The app would end with each NERV update, and NERV would need to run commands from a file.
- **NERV serves the built pages itself.** They would share NERV's address and could read its sign-in; each app also has a server of its own for its data.
- **A free command per app in NERV's settings.** One edited line would run anything.
- **Taking a free port when the own one is used.** Bookmarks and links between apps break, and a wrong program is harder to see.
- **Stopping whatever holds the port.** It may be the owner's own terminal.

## Order and files for F-265-T03 to F-265-T07

Each file is changed by one step at a time. "Then" waits for the step before to be on `main`; "beside" can be built at the same time.

| Order | Step | New files, its own | Existing files it changes |
|---|---|---|---|
| 1 | **T03** registration and state | `src/app-row.ts` (the row the page shows, no Node imports), `src/apps.ts` (read, check, pin), `src/apps-state.ts` (the three questions, the table above), `src/apps-cli.ts` (`add`, `add-site`, `list`, `remove`), `src/apps-api.ts` (`GET /api/apps`), `test/fixtures/stand-in-app/` (`app.json`, its server, `agent.plist` template), `test/apps.test.ts` | `src/config.ts` (the `apps` map, with each app's idle time), `src/cli-commands.ts` and `src/cli-help.ts` (one line each to `apps-cli.ts`), `src/server.ts` (one line that hands `/api/apps` to `apps-api.ts`), `src/runtime-api.ts`, `src/runtime.ts` |
| 2, then | **T04** start and stop | `src/apps-launchd.ts`, `test/apps-start.test.ts` | `src/apps-api.ts` (`POST /api/apps/<id>/start` and `/stop`), `src/runtime-api.ts`, `src/runtime.ts` |
| 3, then | **T05** the page | `web/src/apps-page.ts`, `test/apps-page.browser.mjs` | `web/src/app.ts` (route), `web/src/dashboard/shell.ts` (link), `web/src/i18n.ts`, `docs/STYLE-GUIDE.md` |
| 3, beside T05 | **T06** idle stop | `src/apps-idle.ts`, `test/apps-idle.test.ts` | `src/apps-cli.ts` (`nerv apps idle <id> <minutes>\|always`), `src/runtime.ts` (starts the timer) |
| 4, then | **T07** Update | `src/apps-update.ts`, `test/apps-update.test.ts` | `src/apps-api.ts` (`/update`), `src/runtime-api.ts`, `src/runtime.ts`, `web/src/apps-page.ts`, `web/src/i18n.ts` |

- T03 puts every field of the row in `src/app-row.ts` at once (`updateAvailable`, `stopsAfterMinutes` and `busy` too), so no later step changes it, and T05 needs nothing from T06.
- T05 and T06 share no file. T05 also waits for the compact card in Bricks (bricks:F-006-T27); T06 does not.
- The idle time is set with the command, not on the card: the approved drawing has no control for it.
- Tests use the stand-in, a fake `launchctl` and a fake `lsof`, given to the functions as arguments. The one run with the real launchd is T04's, under the label `com.voidbrain.stand-in`, with a scratch home folder.

Reconsider when an app needs another machine (Grover), a second person uses this Mac, or an app must open on the phone.
