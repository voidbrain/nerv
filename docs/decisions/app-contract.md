# The app contract: how NERV starts, checks, stops and updates an app (F-265-T02)

Status: **proposed 2026-12-22**, waits for its security review. Nothing is built yet.

The owner decided on 2026-12-22, in chat ("launcher ok. can save some space and equal h tho", on the [approved drawing](../design/F-265/README.md)): Hobo is always on; the others stop after 30 minutes without use; each card has an Update button when a newer version exists; only OpenBando opens on the phone. The rest of this page is the agent's design under those decisions.

This page is for two readers: NERV's own steps F-265-T03 to F-265-T10, and each app's project, which does its part in its own backlog. NERV's steps are built with an invented stand-in app and wait for no project.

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

**The id** is 2 to 20 small letters and digits, starting with a letter; no dash, so `com.voidbrain.fpvbuddy-mcp` (FPVBuddy's live tools service) or `~/.nerv-app` can never be an app. `nerv`, `coordinator` and `agent` are reserved. Registration also refuses an id when:

- another launchd file (in `~/Library/LaunchAgents`, `/Library/LaunchAgents` or `/Library/LaunchDaemons`) has its label, or runs, works or logs in `~/.<id>`;
- the label is loaded in launchd from another file than the app's own;
- `~/.<id>` is, holds or lies inside NERV's data home or its install folder.

An app `<id>` has:

- **A built copy** in `~/.<id>/app`, never a checkout: a branch switch or `npm ci` must not reach a running app. Its data is somewhere else (`~/.<id>/data`, or the folder the owner named at the install).
- **A launchd file** with the label `com.voidbrain.<id>`:
  - *Always on* (Hobo): `~/Library/LaunchAgents/com.voidbrain.<id>.plist`, `RunAtLoad` and `KeepAlive` true. **launchd starts it at every login without asking NERV.**
  - *On demand*: `~/.<id>/agent.plist`, `RunAtLoad` true and no `KeepAlive`. launchd does not read it at login; after a crash the app stays off instead of restarting in a loop.
- **A file that says what it is**, `~/.<id>/app/app.json`:

```json
{
  "contract": 1,
  "id": "standin",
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

- `address` is exactly `http://127.0.0.1:<port>`: no name, path or trailing slash. `runs` is `on-demand` or `always`. `update` is a file inside the installed copy, or absent. An unknown field, a missing one or another `contract` number is refused, with the field named.
- **A health answer**: `GET /app/health` on its address, without a sign-in, `Cache-Control: no-store` and no CORS header:

```json
{ "app": "standin", "version": "1.2.0", "lastUse": "2026-12-22T14:00:00.000Z", "busy": false }
```

It holds nothing else: no data, folder, name or key.

- `lastUse` is the last request a person's page or a tool made; the health question never counts, and at the start it is the start time. **Assumption, not asked to the owner:** a page counts as use only while its tab is visible (it then pings its own app once a minute) or a change is being saved. A forgotten hidden tab does not keep an app running; when the owner comes back to it, the page says that the app has stopped and to open it from NERV.
- `busy` is true while stopping would lose something: a change not saved yet, an upload, a running export. The app's server sets it when the change begins and clears it when it is saved. It never depends on pings, so it stays true if the browser freezes the tab. The page saves changes soon after they are made, so `busy` is short.

What each app promises:

- It listens on 127.0.0.1 only, on its own port, and answers only a loopback `Host`. It refuses a change, and any answer with the owner's data, to a request that a browser marks as coming from another site. The process launchd starts is the one that listens, not a child of it.
- On SIGTERM it finishes the write in hand, closes its data and ends within 20 seconds; then launchd kills it.
- An install or update never deletes or changes the owner's data without a snapshot taken first. Hobo's installer is the model.
- An uninstall leaves the data.

## Ports

One port per app, fixed, so a bookmark keeps working. A new app takes the next free ten and adds its line here first. Registration refuses a port of another registered app, of NERV (its configured ones too) or of a service in this table.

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

**Who may register.** The owner, in a real terminal on this Mac: `nerv apps add <id>`. It prints in words what will run, where, on which port and how long, and the owner types the app's id as the yes. Without a terminal on both input and output it refuses; there is no flag that skips the question. A website is `nerv apps add-site <id> --name <name> --url https://…`, asked in the same way. No page, message, tool, model or other base can register an app.

Limit: this stops mistakes and sandboxed jobs, which cannot write NERV's data home. It does not stop a program that already runs as the owner without a sandbox. `opencode` jobs are such programs (`src/coding-agents.ts`), and so is an agent in the owner's own terminal: they could imitate a terminal or write the file directly, as they could edit any file of the owner's.

**What NERV runs.** Four programs by absolute path, with separate arguments and no shell, only for a registered id:

| Program | For |
|---|---|
| `/bin/launchctl` | `print`, `bootstrap`, `bootout` of the app's own label and file |
| `/usr/sbin/lsof` | Who listens on the app's port |
| `/usr/bin/git` | The update mark: `rev-parse`, `merge-base --is-ancestor` and `log -g -1` in the registered checkout. Read only: no fetch, with `GIT_OPTIONAL_LOCKS=0`, `GIT_NO_LAZY_FETCH=1`, no prompt, no pager, hooks and `fsmonitor` switched off, 5 seconds at most |
| NERV's own Node | The update file of the app, inside the update job ("Update") |

Nothing in those arguments comes from a page, a message or the health answer.

**What the launchd file may hold.** Checked at registration and again before each start:

- Its program is a Node binary by absolute path, followed by one file inside `~/.<id>/app`. No shell, `env`, `osascript` or other program, no Node flag before that file.
- Only these keys: `Label`, `ProgramArguments`, `WorkingDirectory`, `EnvironmentVariables`, `RunAtLoad`, `KeepAlive`, `StandardOutPath`, `StandardErrorPath`, `Umask`, `ThrottleInterval`, `ExitTimeOut`, `ProcessType`. `KeepAlive` is only true or false. `ExitTimeOut` is absent or 1 to 20.
- `WorkingDirectory`, `StandardOutPath` and `StandardErrorPath` are inside `~/.<id>`, and no log is inside `app` or the data. Otherwise an app's output could be added to a file such as a shell profile.
- Variables by allowlist: `PATH`, `LANG`, `TZ`, and names that begin with the id in capitals and `_` (`HOBO_PORT`). `add` prints the names and never the values, which can be keys.
- The files, the app's folder and their parents belong to the owner, are not writable by others, and no part of a path is a link.

**What is pinned.** Registration keeps a fingerprint of the launchd file and of every field of `app.json` except `version` and `source.commit`. When it no longer matches, the card says "Changed: register it again" and **NERV** starts and updates nothing. For an always-on app that is all NERV can do: launchd still starts it at login, changed or not. Stop works. Limit: the app's own code is not pinned; a program that can write in the owner's home folder can change it.

**Who may start, stop or update.** The signed-in owner, by a tap: the same sign-in the modules switches need (the owner's browser, a paired phone or the base's own token). The bearer travels in a header, so another site's page cannot send it. The request carries the app's id and nothing else. The native companion, another base, a coding job and Misato cannot; Misato opening an app is F-265-T09, with an approval card. NERV does one thing without a tap: the idle stop.

**One at a time.** Each app has one lock, taken by start, stop, idle stop and update, and held for the whole operation. It names the operation and its process, and counts as left over only when that process is gone. A tap while it is held gets "Updating" or "Stopping" and does nothing; the idle stop skips that minute.

**What is written down.** Each registration, start, stop and update gives one line in the service log: the app, what was asked, whether a tap or the idle stop asked, and the result. NERV has no durable log of the owner's taps today.

**No new address.** NERV never runs `tailscale serve` for an app and never passes an app's page through itself. The app's page is on another port, so it cannot read NERV's page or its sign-in; the link carries no token and opens without a referrer or an opener.

### Who can read or change an app's data on this Mac

An app has no sign-in: whoever reaches its port can read and change what its page can. That is so today for Hobo's server and FPVBuddy's tools service.

| Who | Today | Under this contract |
|---|---|---|
| Another device | No: loopback only | No |
| A web page of another site, in the owner's browser | Depends on the app | No: the app refuses it |
| A program that runs as the owner without a sandbox | Yes; it can also read the files | Yes. Not something a port can prevent |
| NERV's EVA jobs | Yes: only 4317 and 4319 are blocked (`src/policy.ts`) | No: F-265-T10 |
| Claude coding jobs, whose sandbox allows loopback (`src/job-commands.ts`) | Yes, while the app runs, although they cannot read its files | No, as far as the sandbox can block a port: F-265-T10 |

F-265-T10 blocks the ports of every registered app, and FPVBuddy's 8787, for NERV's jobs. It comes before the first app with the owner's data is registered. Where an agent's sandbox cannot block single ports, that agent is named here as a limit.

## The states and what proves them

NERV looks when the page asks for the list, not in the background. It asks launchd (is the label loaded, from which file, with which process), the port (who listens, by `lsof`, and whether a connection to 127.0.0.1 is accepted) and the app's health.

`lsof` shows only the owner's own programs. So a port that accepts a connection while `lsof` shows no listener belongs to another user's program: it counts as in use, "by another program", without a name.

Health is read only from launchd's own process: 2 seconds, no redirect followed, 4 KB at most, JSON with exactly the four fields and their types, the right id. Anything else is no answer.

The first row that fits is the state:

| # | State on the card | Proof | Buttons |
|---|---|---|---|
| 1 | Online | A website: a link, never checked, so the word means only "on the web" | Open |
| 2 | Updating | An update holds the lock and its process lives | none |
| 3 | Update unfinished | An update stopped after it began to change the app ("Update") | Put back |
| 4 | Not installed | No `app.json` | none |
| 5 | Changed | The fingerprint or a check of the launchd file fails | Stop, if loaded |
| 6 | Port in use | Someone other than launchd's process for this label listens on the port, or the port answers and nobody is visible | Stop, if loaded |
| 7 | Running | Loaded from the registered file; its process, and no other, listens on the port, on 127.0.0.1 only; health is right | Open, Stop, Update |
| 8 | Starting | Loaded, and NERV started it less than 60 seconds ago | Stop |
| 9 | Not answering | Loaded with a process that fits no row above, or an always-on app that is loaded without a process (launchd is restarting it after a crash) | Stop |
| 10 | Off | Nothing above: not loaded, or an on-demand app that ended; the port is free | Open, Update |

**A copy started elsewhere**, in a terminal or by a job, is row 6 even when its health answer names the right app. An answer proves nothing: any program can take port 4310 and say it is Clay. So there is no Open there; the owner opens a copy of his own from where he started it.

**A base without launchd** (Linux, Windows) shows its websites and one line: "Apps on this machine need a Mac". `nerv apps add` refuses there and says the same.

**The update mark** goes on Off or Running and takes the badge; the muted line then says whether the app runs. It shows when the installed commit is an ancestor of the checkout's `origin/main` and not equal to it, so a change of documents alone also shows it. NERV fetches nothing for this: the mark can be late, never early. Next to Update stands what is known: "Installed 0123456 · newest known 89abcde, 22 Dec 14:05", the time that `origin/main` last moved on this Mac. If the checkout or the commit is missing, the card says nothing about updates.

## Start, Stop, idle stop

**A port already in use.** Checked before the start. NERV never ends the other program, never takes another port and never opens the page. The card says "Port 4310 is used by node", or "by another program". NERV and another program can still race for the port; then the state is Port in use or Not answering, never Running, because Running needs launchd's own process alone on the port.

**Start.** Lock, fingerprint, launchd file and port checked; a label left loaded without a process is booted out first; then `launchctl bootstrap gui/<uid> <file>`. NERV answers at once and the page asks for the state each second. After 60 seconds without the right answer the card says "Did not start" and names the log; NERV leaves the process for the owner to stop.

**Stop** is `launchctl bootout` of the label. If `busy` is true the page asks once more first: "Clay has something unsaved. Stop anyway?" NERV says "Off" only after launchd no longer lists the label and the port accepts no connection, both within 30 seconds. **That proves** that the program launchd started has ended and that the address no longer answers. It does not prove that:

- a copy started elsewhere is gone: if the port still answers, the card says "Port in use";
- the last change was saved: that is the app's promise on SIGTERM, tested in its own project;
- it stays off: an always-on app comes back at the next login, and its card says so after a Stop.

**Idle stop.** Once a minute, for on-demand apps in the state Running only: stop when `lastUse` is older than the app's time (30 minutes unless the owner set another) and `busy` is false. If health does not answer, or `lastUse` is in the future, the app is left running. The time comes from the app, so a NERV restart changes nothing. After the Mac slept, the first check only looks and the next one may stop, so a visible page can ping first.

## Update

An update runs as a launchd job of its own, `io.nerv.app-update.<id>`, as NERV's own updater does (`src/updater-job.ts`): a NERV restart does not end it. Its launchd file is a fixed text with NERV's Node, NERV's `src/cli.ts` and the id. The job takes the lock, keeps its phase in NERV's home, and calls the app's update file as the owner, with `HOME`, `PATH` (the Node folder and the system's) and `LANG` only, and one of four fixed words:

| Phase | What happens | If it fails, times out or is killed |
|---|---|---|
| check | The app must not be Changed, Port in use or `busy` | Nothing changed. "Clay has something unsaved" |
| `build` | The app builds `origin/main` in a temporary folder and puts the result in `~/.<id>/next`. It never pulls, switches, builds in or writes to the checkout. The old version keeps running. 15 minutes at most | Nothing changed; `next` is thrown away |
| wait | `busy` is asked again, for 2 minutes at most, then the app is stopped as by Stop, if it ran | Not updated; the app is started again if it ran |
| `swap` | Snapshot of the data and the old version kept in `~/.<id>/before-update`; then `next` becomes `app`. An always-on app's launchd file leaves `LaunchAgents` first and comes back last, so a login in between starts nothing half done | `restore` |
| try | NERV starts the new version and waits up to 60 seconds for Running with the new version number | Stop, then `restore` |
| `keep` | The app checks that no data is missing, moves the snapshot to its backups and clears `before-update` | Stop, then `restore` |

- `restore` puts the old version and its data back, from any point of `swap` and any number of times. The app then runs again if it ran before. What the new version saved is set aside, not deleted.
- **After a restart of the Mac or a kill in the middle:** in `build` or before, the next look finds a left-over lock and clears it. From `swap` on, the state is "Update unfinished", NERV starts nothing for this app, and the owner's tap on Put back runs the same job with `restore`. NERV never repairs by itself.
- An app that was off is off again after its update.
- After an update only `version` and `source.commit` of `app.json` may differ; anything else shows Changed, and the owner registers it again.
- An update runs new code from the project's `main`, with its packages. That is what the owner's tap agrees to.

## The phone

A page on another device cannot reach 127.0.0.1 of the Mac. So Open shows on every device for a website, and for an app on the Mac only when NERV's page itself is open at a loopback address (`http://127.0.0.1:4317`). Known limit: on the Mac, NERV opened by its tailnet name looks like another device; the page note then gives the local address. Stop and Update work everywhere the owner is signed in.

## Rejected

- **NERV starts the app as its own child.** The app would end with each NERV update, and NERV would need to run commands from a file.
- **NERV serves the built pages itself.** They would share NERV's address and could read its sign-in; each app also has a server of its own for its data.
- **A free command per app in NERV's settings.** One edited line would run anything.
- **Taking a free port when the own one is used.** Bookmarks and links between apps break, and a wrong program is harder to see.
- **Stopping whatever holds the port.** It may be the owner's own terminal.
- **Open on a copy started outside NERV.** Its health answer can be imitated.
- **An open tab always counts as use.** A forgotten tab would keep an app running for days.

## Order and files for F-265-T03 to F-265-T07 and F-265-T10

Each file is changed by one step at a time. "Then" waits for the step before to be on `main`; "beside" can be built at the same time.

| Order | Step | New files, its own | Existing files it changes |
|---|---|---|---|
| 1 | **T03** registration and state | `src/app-row.ts` (the row the page shows, no Node imports), `src/apps.ts` (read, check, pin, `apps.json`), `src/apps-state.ts` (the questions and the table above), `src/apps-cli.ts` (`add`, `add-site`, `list`, `remove`), `src/apps-api.ts` (`GET /api/apps`), `test/fixtures/stand-in-app/`, `test/apps.test.ts` | `src/server.ts` (one option and one line after the owner check, which hands `/api/apps` to `apps-api.ts`), `src/cli.ts` (one line that passes it), `src/cli-commands.ts` and `src/cli-help.ts` (one entry each) |
| 2, then | **T04** start, stop, the lock | `src/apps-launchd.ts`, `src/apps-lock.ts`, `test/apps-start.test.ts` | `src/apps-api.ts` (`POST /api/apps/<id>/start` and `/stop`) |
| 2, beside T04 | **T10** jobs cannot reach the apps | `test/apps-job-ports.test.ts` | `src/policy.ts`, `src/egress-proxy.ts`, `src/eva-runner.ts`, `src/job-commands.ts` |
| 3, then | **T05** the page | `web/src/apps-page.ts`, `test/apps-page.browser.mjs` | `web/src/app.ts` (route), `web/src/dashboard/shell.ts` (link), `web/src/i18n.ts`, `docs/STYLE-GUIDE.md` |
| 3, beside T05 | **T06** idle stop | `src/apps-idle.ts`, `test/apps-idle.test.ts` | `src/apps-cli.ts` (`nerv apps idle <id> <minutes>\|always`), `src/cli.ts` (starts and ends the timer with the service) |
| 4, then | **T07** Update | `src/apps-update.ts`, `test/apps-update.test.ts` | `src/apps-api.ts` (`/update`, `/restore`), `src/apps-cli.ts` (the job's own entry), `web/src/apps-page.ts`, `web/src/i18n.ts` |

- Registrations, fingerprints and idle times live in `apps.json` in NERV's home (mode 0600), not in `config.json`: `src/config.ts` and `src/runtime.ts` stay untouched. A file that cannot be read starts nothing and says so.
- T03 puts every field and state of the row in `src/app-row.ts` at once (the update mark, the idle time and `busy` too), so no later step changes it, and T05 needs nothing from T06.
- T05 also waits for the compact card in Bricks (bricks:F-006-T27); T06 does not.
- The idle time is set with the command, not on the card: the approved drawing has no control for it. "Put back" uses the place of Update.
- Tests use the stand-in and fakes for `launchctl`, `lsof` and `git`, given to the functions as arguments. The one run with the real launchd is T04's, with the label `com.voidbrain.standin` and a scratch home folder.

Reconsider when an app needs another machine (Grover), a second person uses this Mac, or an app must open on the phone.
