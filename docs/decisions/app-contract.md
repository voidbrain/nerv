# The app contract: how NERV starts, checks, stops and updates an app (F-265-T02)

Status: **approved in security review 2026-12-22**, as a design; no code or launchd behaviour is proven by that. F-265-T04, F-265-T07 and F-265-T10 each get a security review of their own.

The owner decided on 2026-12-22, in chat ("launcher ok. can save some space and equal h tho", on the [approved drawing](../design/F-265/README.md)): Hobo is always on; the others stop after 30 minutes without use; each card has an Update button when a newer version exists; only OpenBando opens on the phone. The rest of this page is the agent's design under those decisions.

This page is for two readers: NERV's own steps F-265-T03 to F-265-T10, and each app's project, which does its part in its own backlog. NERV's steps are built with an invented stand-in app and wait for no project.

## How each app starts today

Read in the repositories' `origin/main` and in this Mac's launchd files on 2026-12-22. No service was started or stopped.

| App | Start today | Address | What the contract still needs |
|---|---|---|---|
| Hobo | `npm run service -- install`, on its main since hobo#123: a launchd service with its own copy in `~/.hobo/app`. On this Mac it is not loaded yet | 127.0.0.1:4330 | `app.json`, the health answer (hobo:F-038-T01), a build file that needs no checkout |
| Clay | `npm run clay:open -- <file>` builds, then serves one file until Ctrl-C | 127.0.0.1:4310 | An installed copy and a first page (clay:F-022) |
| Blueprints | `npm run page -- <data folder>` after `npm run build:web` | 127.0.0.1:4320 | An installed copy on its new port (blueprints:F-028) |
| FPVBuddy, the page | `ng serve`, with invented data | localhost:4200 | Real data and an installed copy (fpvbuddy:F-114) |
| FPVBuddy, the tools for NERV | launchd service `com.voidbrain.fpvbuddy-mcp`, always on, run from the checkout's `dist` | port 8787 | Nothing: it is not an app of this page. NERV never starts or stops it here |
| Bricks' catalogue | `ng serve catalogue` | localhost:4200 | An installed copy (bricks:F-088) |
| OpenBando | A public website | https | Nothing to start |
| Blocks | Nothing: packages that other projects import | none | No card |
| Grover | Not built yet; its hub is meant for a Raspberry Pi | none | A card once it exists |

## The parts of an installed app

**The id** is 2 to 20 small letters and digits, starting with a letter; no dash, so `com.voidbrain.fpvbuddy-mcp` (FPVBuddy's live tools service) or `~/.nerv-app` can never be an app. `nerv`, `coordinator` and `agent` are reserved, and so are `node`, `dyld`, `openssl` and `ssl`: their variables (`NODE_OPTIONS`) would steer the program itself. Registration also refuses an id when:

- another launchd file (in `~/Library/LaunchAgents`, `/Library/LaunchAgents` or `/Library/LaunchDaemons`) has its label, or runs, works or logs in `~/.<id>`, in the spellings NERV knows (capitals, a relative path, character codes, split by comments). A file that NERV cannot read or that has anything but plain tags, comments and CDATA (words of its own, an open comment, a processing instruction), or that is not XML in UTF-8, is listed for the owner as not checked;
- the label is loaded in launchd from another file than the app's own;
- `~/.<id>` is, holds or lies inside NERV's data home or its install folder;
- it is a name whose folder other programs use: `ssh`, `gnupg`, `aws`, `config`, `cache`, `claude`, `codex`, `docker`, `npm`, `git`. An app's installer also refuses a `~/.<id>` that exists and is not its own.

An app `<id>` has:

- **A built copy**, never a checkout: a branch switch or `npm ci` must not reach a running app. The first install puts it in `~/.<id>/app`; each update adds a folder beside it, `~/.<id>/versions/<commit>`. A version folder is exactly `~/.<id>/app` or `~/.<id>/versions/<40 hex digits>`, nothing else. `apps.json` records which one is current; below, "the version folder" is that one, and the launchd file must name it.
- **Its data** outside every version folder: in `~/.<id>/data`, or in a folder the owner named (Blueprints, Clay) or shares with another program (FPVBuddy's store).
- **A launchd file** with the label `com.voidbrain.<id>`:
  - *Always on* (Hobo): `~/Library/LaunchAgents/com.voidbrain.<id>.plist`, `RunAtLoad` and `KeepAlive` true. **launchd starts it at every login without asking NERV.**
  - *On demand*: `~/.<id>/agent.plist`, `RunAtLoad` true and no `KeepAlive`. launchd does not read it at login; after a crash the app stays off instead of restarting in a loop.
- **A file that says what it is**, `app.json` in the version folder:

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
  "data": "own",
  "build": "build.mjs"
}
```

- `address` is exactly `http://127.0.0.1:<port>`: no name, path or trailing slash. `runs` is `on-demand` or `always`. `data` is `own` (in `~/.<id>/data`, and only this app writes there) or `elsewhere`. `build` is a file inside the version folder that builds the next version ("Update"), or absent. In `versions/<commit>` the `source.commit` is that commit. An unknown field, a missing one or another `contract` number is refused, with the field named.
- **A health answer**: `GET /app/health` on its address, without a sign-in, `Cache-Control: no-store` and no CORS header:

```json
{ "app": "standin", "version": "1.2.0", "lastUse": "2026-12-22T14:00:00.000Z", "busy": false }
```

It holds nothing else: no data, folder, name or key.

- `lastUse` is the last request a person's page or a tool made; the health question never counts, and at the start it is the start time. **Assumption, not asked to the owner:** a page counts as use only while its tab is visible (it then pings its own app once a minute). A change being saved is `busy`, not a use. A forgotten hidden tab does not keep an app running; when the owner comes back to it, the page says that the app has stopped and to open it from NERV.
- **A use is one of two requests, and nothing else moves `lastUse`:** the page's own ping, a POST whose `Origin` is exactly the app's address; or a tool's real request, which carries a header of the tool's own that a page elsewhere cannot add without the app's permission. Opening a page or loading an image is no use by itself, also when it is answered: an image on another site must not keep an app awake. A foreign `Origin` never counts, NERV's page on its other port included. A missing `Sec-Fetch-Site` proves nothing, because not every browser sends it.
- `busy` is true while stopping would lose something: a change not saved yet, an upload, a running export. The app's server sets it when the change begins and clears it when it is saved. It never depends on pings, so it stays true if the browser freezes the tab. The page saves changes soon after they are made, so `busy` is short.
- **Allowed exception: edits that only the open tab holds.** An app whose page saves on a button may leave them out of `busy` (Blueprints does), if its page keeps them after the app has stopped, warns before the tab is left or reloaded, says that the app has stopped, and can save them once the app runs again. After an update or a way back another version or older data may answer: the server then takes such a save safely or refuses it clearly, never overwrites newer data in silence, and the tab keeps the edits when it is refused. A save in progress is `busy` for every app. NERV cannot know of such edits, so what it says after a Stop holds for every app ("Start, Stop, idle stop").

What each app promises:

- It listens on 127.0.0.1 only, on its own port, and answers only a loopback `Host`. It refuses a change, and any answer with the owner's data, to a request that a browser marks as coming from another site. The process launchd starts is the one that listens, not a child of it.
- Every page it answers has the header `Content-Security-Policy: frame-ancestors 'none'`. Otherwise a hidden frame on another site would load the real page, whose pings are same-origin and count as use. NERV needs no exception: it opens an app in its own tab and never shows one in a frame. If it ever should, each app would name NERV's one local address there instead of `'none'`, and this page and its security review change first.
- On SIGTERM it finishes the write in hand, closes its data and ends within 20 seconds; then launchd kills it.
- An install never deletes or changes the owner's data without a snapshot taken first; Hobo's installer is the model. A version whose data is `elsewhere` writes nothing, at a start or later, that the version before cannot read; each such app has a test that the previous version reads what the new one wrote.
- An uninstall leaves the data.
- **An install, an update or an uninstall deletes a version folder only with the exact place and then the proof.** The place: exactly `~/.<id>/app` or `~/.<id>/versions/<40 hex digits>`, a real folder, no link in any part of the path. The proof: its `app.json` has the app's id, or the app's own launchd file runs from it. Neither is enough alone: the owner's checkout can hold an `app.json` too, or be named by an old launchd file, and is never deleted. A path read from a file or a setting is never a reason to delete. What does not fit stays, and is named.
- An installer refuses a data folder that is, holds or lies inside `~/.<id>/app` or `~/.<id>/versions`, where a version's end would delete it.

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

**Who may register.** The owner, in a real terminal on this Mac: `nerv apps add <id>`. It prints in words what will run, where, on which port and how long, and the owner types the app's id as the yes. Without a terminal on both input and output it refuses; there is no flag that skips the question. A website is `nerv apps add-site <id> --name <name> --url https://…`, asked in the same way; `--icon` and `--en` with `--it` add the icon and the line of text on its card. No page, message, tool, model or other base can register a new app.

**Registering a changed app again** (B-665-T01; the owner, 2027-01-01: "button to directly execute command or at least open terminal"). The card of a registered app that shows as Changed has **Register again**. NERV reads the app's files with every check of `nerv apps add`, and the page shows all that the terminal prints: the name, the version, the folder, what runs, the address, how long it runs, its data, the launchd file, what an update would run and from which checkout, and the names of the variables. It says whether the launchd file or `app.json` differs in more than the version. The yes is not the tap: it is Touch ID, an Apple Watch or the Mac's password in the dialog of macOS that a terminal without the guard asks for too ([web terminals](web-terminals.md)), with the four digits the page shows. It counts for exactly what was shown: a file that changed in between is refused, and so is a yes after Cancel on the page. Only a page on this Mac, signed in there, can ask; a phone, another base, a coding job, Misato and the admin token cannot, and an app NERV does not know yet is still registered in a terminal.

Limit: this stops mistakes and sandboxed jobs, which cannot write NERV's data home. It does not stop a program that already runs as the owner and may write there. `opencode` jobs are such programs (their sandbox guards only the repository's `.git` until B-491-T03, `src/opencode-sandbox.ts`), and so is an agent in the owner's own terminal: they could imitate a terminal or write the file directly, as they could edit any file of the owner's.

**What NERV runs.** Five programs by absolute path, with separate arguments and no shell, only for a registered id:

| Program | For |
|---|---|
| `/bin/launchctl` | `print`, `bootstrap`, `bootout` of the app's own label and file |
| `/usr/sbin/lsof` | Who listens on the app's port |
| `/usr/bin/git` | The update mark: `rev-parse`, `merge-base --is-ancestor` and `log -g -1` in the registered checkout. Read only: no fetch, with `GIT_OPTIONAL_LOCKS=0`, `GIT_NO_LAZY_FETCH=1`, no prompt, no pager, hooks and `fsmonitor` and signature checks switched off, 5 seconds at most |
| `/bin/ps` | When a process started, for the lock |
| NERV's own Node | The app's `build` file, inside the update job ("Update") |

Nothing in those arguments comes from a page, a message or the health answer.

**What the launchd file may hold.** Checked at registration and again before each start:

- Its program is a Node binary by absolute path (a package manager's link to it is allowed, such as Homebrew's `/opt/homebrew/opt/node/bin/node`, which stays valid when Node is updated; the program it leads to is called `node` too, is the owner's or the system's and not writable by others; `add` prints it), followed by one file inside the version folder and nothing else. No shell, `env`, `osascript` or other program, no Node flag before that file. Limits: a program renamed to `node` cannot be told from Node, and Homebrew's `bin` folder is writable by this Mac's administrators, so another administrator could swap the link.
- Only these keys: `Label`, `ProgramArguments`, `WorkingDirectory`, `EnvironmentVariables`, `RunAtLoad`, `KeepAlive`, `StandardOutPath`, `StandardErrorPath`, `Umask`, `ThrottleInterval`, `ExitTimeOut`, `ProcessType`. `KeepAlive` is only true or false. `ExitTimeOut` is absent or 1 to 20. `Umask` is absent or keeps group and others from writing; `ProcessType` is one of launchd's four words; `ThrottleInterval` is a number.
- `WorkingDirectory` is `~/.<id>` or inside it. `StandardOutPath` and `StandardErrorPath` are files directly in `~/.<id>/logs`. Otherwise an app's output could be added to a file such as a shell profile.
- It is plain XML with only the types these keys need. A comment, a character code, a control character or a repeated key is refused, so NERV and launchd cannot read one file in two ways.
- Variables by allowlist: `PATH`, `LANG`, `TZ`, and names that begin with the id in capitals and `_` (`HOBO_PORT`). `add` prints the names and never the values, which can be keys.
- The files, the app's folder and their parents belong to the owner, are not writable by others, and no part of a path is a link.

**What is pinned.** Registration keeps a fingerprint of the launchd file's content, with the current version folder's path (whole, or followed by `/`) replaced by a mark, and of every field of `app.json` except `version` and `source.commit`. So a switch made by NERV changes nothing in it, and a launchd file that names any other folder than the recorded one shows as Changed. When it no longer matches, the card says "Changed", offers Register again, and **NERV** starts and updates nothing. For an always-on app that is all NERV can do: launchd still starts it at login, changed or not. Stop works. Limit: the app's own code is not pinned; a program that can write in the owner's home folder can change it.

**Who may start, stop or update.** The signed-in owner, by a tap: the same sign-in the modules switches need (the owner's browser, a paired phone or the base's own token). The bearer travels in a header, so another site's page cannot send it. The request carries the app's id and nothing else; only Stop can add the owner's second yes for an app that is `busy`. The native companion, another base, a coding job and Misato cannot; Misato opening an app is F-265-T09, with an approval card. NERV does one thing without a tap: the idle stop.

**One at a time.** Each app has one lock, taken by start, stop, idle stop and update, and held for the whole operation. It holds the operation, its process number and when that process started (in UTC, so a journey changes nothing), and counts as left over when no process has both. A lock that cannot be read refuses the operation. The reason for the start time: after a restart of the Mac another program can have the same number. A tap while it is held gets "Updating" or "Stopping" and does nothing; the idle stop skips that minute.

**What is written down.** Each registration, removal, start, stop and update gives one line in the service log: the app, what was asked, whether a tap or the idle stop asked, and the result. NERV has no durable log of the owner's taps today.

**No new address.** NERV never runs `tailscale serve` for an app and never passes an app's page through itself. The app's page is on another port, so it cannot read NERV's page or its sign-in; the link carries no token and opens without a referrer or an opener. Open on an app that is off opens NERV's own waiting tab (`/apps/open`) at the tap; the Apps page starts the app and tells that tab, on a channel only NERV's pages hear, when to go on or why not. Each tap has its own random id, in the tab's address and in every message, so another Apps page or an earlier tap never answers for it. The waiting tab holds no sign-in and starts nothing, so a link to it does nothing. The page shows Open for an app only when NERV is open at this machine's own address, because an app's address leads nowhere elsewhere.

### Who can read or change an app's data on this Mac

An app has no sign-in: whoever reaches its port can read and change what its page can. That is so today for Hobo's server and FPVBuddy's tools service.

| Who | Before F-265-T10 | Under this contract |
|---|---|---|
| Another device | No: loopback only | No |
| A web page of another site, in the owner's browser | Depends on the app | No: the app refuses it |
| A program that runs as the owner without a sandbox | Yes; it can also read the files | Yes. Not something a port can prevent |
| NERV's EVA jobs | EVA-03, the only class NERV starts today: no, it has no network. EVA-01 and EVA-02: yes, when granted the port | No: neither directly nor through the job's proxy |
| Claude and claude-sdk coding jobs (`src/job-commands.ts`) | Yes, while the app runs, although they cannot read its files | **Yes: a limit**, see below |
| Codex and Antigravity coding jobs | Their commands: no, unless the owner's own Codex settings open its network | Commands they run in their sandbox: no. **Tools from the owner's own saved settings: not tested** |
| OpenCode coding jobs, which have no sandbox | Yes | **Yes: a limit**, as for any program without a sandbox |

F-265-T10 closes the ports of every registered app, the fixed ports of the table in "Ports" and FPVBuddy's 8787 to NERV's jobs, where the job's sandbox can. The fixed ones count without a registration, because a removed app can still run. It comes before the first app with the owner's data is registered. Because of the limit for Claude and OpenCode jobs, the owner was asked about Hobo (F-265-T11) and answered on 2026-12-25: **it may be registered as it is**.

**What each sandbox can block**, measured 2026-12-22 on macOS 27.2 with two servers of the test's own on 127.0.0.1, one on a registered port (4390) and one on a free port, and a third the job itself starts:

| Job | Registered port | Free port | Its own server | One port alone can be closed |
|---|---|---|---|---|
| EVA-01 and EVA-02 (`sandbox-exec`) | refused | reached when granted | not tried: its classes take no incoming connection | Yes: one deny line in a profile that allows the rest closed 4390 and nothing else |
| Claude 2.1.355, with NERV's job settings | reached | reached | reached | No: `allowLocalBinding` opens every local port or none. `deniedDomains` with the address and port changed nothing; without `allowLocalBinding` all three were refused, also with `allowLocalPorts` naming the free port |
| Codex 0.171, `workspace-write` | refused | refused | cannot start one | No: its network setting opens all or none; NERV keeps it closed |
| Antigravity 1.6.2, `--sandbox` | refused | refused | starts, but cannot be reached | Not needed |

- **EVA**: the sandbox denies the ports after every allow, the proxy refuses them although Scrolls allows them, and a job that asks for one is not started. `apps.json` is read when the job starts: an app registered later on a port outside the table is closed to the next job. When it cannot be read, no job with a network starts. On Linux a job with raw port grants shares the machine's network, so this list does not hold there; apps run only on a Mac.
- **Claude, the limit**: a job's own tests start servers and must reach them, so NERV cannot close all local ports. NERV cannot put its own sandbox around Claude's either: macOS refuses one inside another. **So a Claude job can read and change an app's data through its port while the app runs.** The job command list does not prevent it: it allows `node <file>` and `npm test`, so a job can run any code it wrote. What it read can leave the Mac: in what it sends to its model, and in a commit on its branch, which may be pushed. Only an app that is off is out of its reach. For NERV's own services the owner chose a token that no job can hold (B-378-T03, in [coding jobs](coding-jobs.md)); the apps have none.
- **Codex and Antigravity**: measured for the commands a job runs in its sandbox. Tool servers (MCP) that the owner saved in his own settings of these programs may run outside that sandbox; NERV does not switch them off, and nobody tested them.
- **Codex**: NERV now passes `sandbox_workspace_write.network_access=false` itself. Without it, an owner's Codex settings that open the network for his own sessions would open every local port to a job too (measured).

**An alternative: a key for the app's data**, as NERV's own services have (not built; the owner chose Hobo without it in F-265-T11). It leaves the jobs' own servers and tests alone:

- The app makes a random key at its first start, in a file of its own under `~/.<id>`, mode 0600. A Claude job cannot read the owner's home folder, so it cannot read the key.
- Every request for data needs the key in a header. The page's own files and `/app/health` stay without one: they hold no data.
- NERV's Open reads the file and opens the page with the key after `#`, which no browser sends to a server. The page keeps it in its own storage and removes it from the address. Not a cookie: browsers send cookies to every port of 127.0.0.1, also to a server that a job started.
- A tool that reads the app's data, as NERV's modules do, reads the same file.

It closes Claude and claude-sdk jobs. It does not close OpenCode jobs, which can read the file as any program of the owner's can, until they have a sandbox (B-491-T02). What stays: while the app is off, a job could answer on its port with a page of its own and take a key the browser kept; for an app that is always on that is only the moment of a restart. A bookmark works only after the first Open from NERV in that browser, and pictures that the page loads by address need a way of their own, because an image request carries no header.

Estimate, not a measurement: 1.5 h agent in NERV (the contract, Open, the stand-in, tests and security review). Each app has its own part, about as much, in its own backlog.

## The states and what proves them

NERV looks when the page asks for the list, not in the background. It asks launchd (is the label loaded, from which file, with which process), the port (who listens, by `lsof`, and whether a connection to 127.0.0.1 is accepted) and the app's health.

`lsof` shows only the owner's own programs. So a port that accepts a connection while `lsof` shows no listener belongs to another user's program: it counts as in use, "by another program", without a name.

Health is read only from launchd's own process: 2 seconds, no redirect followed, 4 KB at most, JSON with exactly the four fields and their types, the right id. Anything else is no answer.

While the phase is `switch` or `try`, the version folder that the rows below check is the new one of the update's record. The first row that fits is the state:

| # | State on the card | Proof | Buttons |
|---|---|---|---|
| 1 | Online | A website: a link, never checked, so the word means only "on the web" | Open |
| 2 | Updating | An update holds the lock and its process lives | none |
| 3 | Update unfinished | The phase written last is `switch`, `try` or `back`, and no process holds the lock. Not in `switch` or `try` when the new version is Running ("Update") | Put back |
| 4 | Not installed | No launchd file, or no `app.json` in the version folder it names | none |
| 5 | Changed | The fingerprint or a check of the launchd file fails | Stop, if loaded |
| 6 | Port in use | Someone other than launchd's process for this label listens on the port, or the port answers and nobody is visible | Stop, if loaded |
| 7 | Running | Loaded from the registered file; its process, with its program in the version folder, and no other listens on the port, on 127.0.0.1 only; health is right | Open, Stop, Update |
| 8 | Starting | Loaded, and NERV started it less than 60 seconds ago | Stop |
| 9 | Not answering | Loaded with a process that fits no row above, or an always-on app that is loaded without a process (launchd is restarting it after a crash) | Stop |
| 10 | Off | Nothing above: not loaded, or an on-demand app that ended; the port is free | Open, Update |

**If launchd or `lsof` gives no answer at all**, nothing is proven: the card says Not answering, without a button.

**A copy started elsewhere**, in a terminal or by a job, is row 6 even when its health answer names the right app. An answer proves nothing: any program can take port 4310 and say it is Clay. So there is no Open there; the owner opens a copy of his own from where he started it.

**A base without launchd** (Linux, Windows) shows its websites and one line: "Apps on this machine need a Mac". `nerv apps add` refuses there and says the same.

**The update mark** goes on Off or Running and takes the badge; the muted line then says whether the app runs and the two commits ("Off · 0123456 → 89abcde"), or, for an app without a build file, to reinstall it in a terminal. It shows when the installed commit is an ancestor of the checkout's `origin/main` and not equal to it, so a change of documents alone also shows it. NERV fetches nothing for this: the mark can be late, never early. Update asks once, with what is known: "Installed: 0123456. Newest known: 89abcde, 22 Dec 14:05", the time that `origin/main` last moved on this Mac. If the checkout or the commit is missing, the card says nothing about updates.

## Start, Stop, idle stop

**A port already in use.** Checked before the start. NERV never ends the other program, never takes another port and never opens the page. The card says "Port 4310 is used by node", or "by another program". NERV and another program can still race for the port; then the state is Port in use or Not answering, never Running, because Running needs launchd's own process alone on the port.

**Start.** Lock, fingerprint, launchd file and port checked; a label left loaded without a process is booted out first; then `launchctl bootstrap gui/<uid> <file>`. NERV answers at once and the page asks for the state each second. The start's lock ends here, so Stop works while the app starts; a second Start finds it Starting and does nothing. NERV remembers a start in memory only: after a NERV restart an app that is still starting shows Not answering until it answers. Between the check of the launchd file and `bootstrap` a program that runs as the owner could swap the file; that is the limit named in "Who may register". After 60 seconds without the right answer the card says "Did not start" and names the log; NERV leaves the process for the owner to stop.

**Stop** is `launchctl bootout` of the label. If `busy` is true the page asks once more first: "Clay has something unsaved. Stop anyway?" It also asks when the app has a process and NERV cannot ask it, because its health does not answer, its launchd file no longer passes the checks, or another program is on its port too: "NERV cannot tell whether Clay has something unsaved. Stop anyway?" Until the second yes NERV refuses, in every state but Starting. NERV says "Off" only after launchd no longer lists the label and the port accepts no connection, both within 30 seconds. **That proves** that the program launchd started has ended and that the address no longer answers. After it NERV adds one line, for every app: "If its page is still open with something unsaved, keep that tab: open the app again from here and save there." The same line stands in the question before an update.

It does not prove that:

- a copy started elsewhere is gone: if the port still answers, the card says "Port in use";
- the last change was saved: that is the app's promise on SIGTERM, tested in its own project;
- it stays off: an always-on app comes back at the next login, and its card says so after a Stop.

**Idle stop.** Once a minute, for on-demand apps in the state Running only: stop when `lastUse` is older than the app's time (30 minutes unless the owner set another) and `busy` is false. If health does not answer, or `lastUse` is in the future, the app is left running. The time comes from the app, so a NERV restart changes nothing. After the Mac slept, the first check only looks and the next one may stop, so a visible page can ping first; so does the first check after NERV starts. More than 90 seconds between two checks, or a clock set back, counts as a sleep. The minute's check asks each such app's health and nothing else; only when that says unused does NERV take the lock, prove the state Running and ask again. `nerv apps idle <id> <minutes>|always` sets the time, 3 to 1440 minutes, and `apps.json` with another number is not read: a visible page reports once a minute, so three minutes leave room for a lost report. A stop that fails is tried again each minute and logged once, until its reason changes or the app is used again. An app that is always on takes none, because macOS starts it at every login.

## Update

**NERV keeps the previous version beside the new one and changes only which one launchd starts.** The app does one thing: it builds its next version into a folder that NERV names. Everything that can break halfway is NERV's own code, so nothing depends on the update code of an app that may be half replaced.

An update runs as a launchd job of its own, `io.nerv.app-update.<id>`, as NERV's own updater does (`src/updater-job.ts`): a NERV restart does not end it. Its launchd file is a fixed text with NERV's Node, NERV's `src/cli.ts`, the word `update` or `back`, and the id; the command refuses when launchd did not start it under that label. The job takes the lock and keeps **one record of this update** in NERV's home. The record is always written whole: to a new file, flushed to the disk, renamed, and the folder flushed, before the next action begins. It holds the phase together with everything a way back needs: the old and the new version folder, the full old launchd text, whether the app ran, whether it had a `data` folder, the name of the snapshot, the name and time for data set aside, and the current and previous folder that `apps.json` named. So `switch` is never written without them.

| Phase | What happens | Limit | If it fails, times out or is killed |
|---|---|---|---|
| `ask` | The app must not be Changed, Port in use, `busy` or **Update unfinished**. The new commit is fixed here: the checkout's `origin/main` as this Mac knows it. Old folders are deleted (below) | 1 min | Nothing of the installed app changed: "Clay has something unsaved" |
| `build` | `<node> <version folder>/<build file> ~/.<id>/versions/<commit>.new <commit>`, with NERV's own Node, `HOME`, `PATH` (the Node folder and the system's) and `LANG` only. NERV has made that folder, empty, just before: the build fills it and does not make it. It runs in a process group of its own, which ends with it or at the limit. It builds **that commit** in a temporary folder; it never pulls, switches, builds in or writes to the checkout. NERV checks the result as at a registration, and that its `source.commit` is the asked one, then renames it to `<commit>`. The old version keeps running | 15 min | Nothing changed; the `.new` folder is deleted by the next update |
| `stop` | `busy` is asked again, then the app is stopped as by Stop, if it ran | 2 min | The old version is started again if it ran; after a kill it is Off |
| `copy` | Only for `data: own`: the stopped app's `data`, if there is one, is copied to `~/.<id>/snapshots/<time>.new`, then renamed | 5 min | As `stop`; the copy is deleted by the next update |
| `switch` | The launchd file with the new version folder's path (in the program, and in a variable that names a place inside the old one, as Hobo's page folder) is written beside the old one, then renamed over it. One rename: a login at that moment starts the old version or the new one, never a mix | 10 s | `back` |
| `try` | NERV starts the new version and waits for Running, with launchd's process running from the new version folder | 60 s | `back` |
| `done` | `apps.json` names the new folder as current and the old one as previous. The app runs, or is stopped again if it was off | | |

`back` puts the version before in place again. It uses only this update's record; if the record is missing or cannot be read, it stops before its first step and says so. It also stops there when the launchd file is neither the old text nor the one this update wrote (somebody installed the app anew: `nerv apps add` then registers it as it is and closes the update; see "Registering again" for phase `back`), when the old version or the snapshot is gone, or when the list of made folders cannot be read.

1. The app is stopped. **If it does not stop, `back` ends here**, before any data is touched, and the state stays Update unfinished. An always-on app's launchd file then leaves `LaunchAgents`, whichever version it names, so that no login starts the app before step 4.
2. Only for `data: own`: `data`, if there is one, is renamed to the record's set-aside name, unless that name exists already. What the new version saved stays there. After a kill in `switch` with the old launchd text still in place, the new version never ran: then nothing is set aside, and what was saved since stays in `data`. The record then says that this is done: what the old version saves after a way back that was killed late is not put aside by the next one.
3. Only for `data: own`: the snapshot is copied to `data.new`, which is renamed to `data`, unless `data` exists already. A half-made `data.new` is thrown away first. If the app had no `data` folder before the update, there is no snapshot and this step does nothing: the old version starts without data, as it was.
4. The record's old launchd text is put in its place, `apps.json` gets the current and previous folder of before the update again (a kill in `done` can have changed them), and the app is started if it ran. Then the phase is `done`.

Each step looks at what is there, so `back` can run any number of times and from any point. It needs no code of the app, and the old version's folder was never touched. It has 10 minutes.

- **When the job itself sees the failure**, it runs `back` at once. **After a kill or a restart of the Mac:** in `ask`, `build`, `stop` or `copy` nothing of the installed app has changed, and the next look clears the lock. **If the new version is found Running after a kill in `switch` or `try`** (launchd kept it, or a login started it), the update worked: the card shows Running, and NERV's first look that finds it so takes the lock and writes `done`. After that, work done in the new version can no longer be put aside. If the Mac restarts before any look, an on-demand app is off and Update unfinished; then the warning below names the date. Otherwise, in `switch`, `try` or `back`, the state is "Update unfinished", NERV starts nothing for this app, and the owner's tap on Put back runs the same job with `back`. Before the tap counts, the page says what it means: "Back to version 1.2.0. What was saved since 22 Dec 14:05 is put aside in <folder>."
- **Nothing is cleared at the end of an update**, so there is no moment without a way back. Two version folders stay: the current and the previous one. **NERV deletes only what it made.** For each app it keeps a list in its home of every `.new` folder, version folder, snapshot and `data.new`, written and flushed before the thing is made, and struck off after it is deleted. If the path already exists and is not on the list, the update stops and names it, and the making itself fails on a path that exists: NERV never lists what somebody else made. If the list is missing while the app has versions or snapshots, or cannot be read, NERV deletes nothing, updates nothing and starts no new list over it; it says so. The next update deletes in its `ask` phase, from that list only: the version folders that are neither current nor previous, the `.new` folders, and the snapshots other than the last three. A version folder also needs the place and proof of "The parts of an installed app", with the commit of its name. `~/.<id>/app`, which the installer made, needs that place and proof and goes once it is neither. What is on no list stays. After a `back`, current and previous are what they were before the update; so a `versions/<commit>` left by a failed try is deleted there, and the same commit is built afresh. What was set aside is never deleted by NERV.
- An app whose data is `elsewhere` gets its old version back and its data as it is; that is why it may only write what the previous version can read.
- **What the card says of a failure.** The record keeps why the last update or way back did not end well. The card says it in one sentence while the update is still offered or unfinished, with the path to look at when there is one. An update killed before `switch` says that it was interrupted. A record that cannot be read makes the app Not answering, without a button; the other apps are shown as usual.
- **Registering again.** In phase `back` an app's own data may still be aside, so `nerv apps add` and `remove` refuse and point to Put back. They also refuse with a record they cannot read. An app whose data is `elsewhere` is registered at any time: its data is never set aside. For the case where Put back keeps failing, it names the folders where the data can be and the record: the owner puts the right data in `data`, lets the app's own installer write the launchd file again if it is gone, moves the record away but keeps it (the old launchd text is only there), and registers again. NERV does none of this.
- **`apps.json` has several writers** (this job for each app, and `nerv apps`), so each change is read, made and written under one lock of the system, `apps-json.lock` in NERV's home, which a process that dies does not leave behind.
- **A job that has not begun after 15 seconds** is said to be late, not failed: a busy Mac may still start it, and the card then shows it.
- While an update runs, `nerv apps add`, `idle` and `remove` refuse for that app: the update writes `apps.json` at its end.
- NERV does not count an app's data. An app that wants to say "3 places are missing" says it on its own page; the snapshot is still there.
- After an update only `version` and `source.commit` of `app.json` may differ; anything else fails `build`, and the owner installs and registers that version himself.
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
- **The app swaps its own folder, with words for swap, keep and restore** (this page's second version). A kill in the middle could leave no code to restore with, and each app would have to get the hard part right.
- **An open tab always counts as use.** A forgotten tab would keep an app running for days.

## Order and files for F-265-T03 to F-265-T07 and F-265-T10

Each file is changed by one step at a time. "Then" waits for the step before to be on `main`; "beside" can be built at the same time.

| Order | Step | New files, its own | Existing files it changes |
|---|---|---|---|
| 1 | **T03** registration and state | `src/app-row.ts` (the row the page shows, no Node imports), `src/apps-plist.ts` (reads the launchd file), `src/apps.ts` (read, check, pin, `apps.json`), `src/apps-state.ts` (the questions and the table above), `src/apps-cli.ts` (`add`, `add-site`, `list`, `remove`), `src/apps-api.ts` (`GET /api/apps`), `test/fixtures/stand-in-app/`, `test/apps.test.ts` | `src/server.ts` (one option and one line after the owner check, which hands `/api/apps` to `apps-api.ts`), `src/cli.ts` (one line that passes it), `src/cli-commands.ts` and `src/cli-help.ts` (one entry each) |
| 2, then | **T04** start, stop, the lock | `src/apps-launchd.ts`, `src/apps-lock.ts`, `test/apps-start.test.ts` | `src/apps-api.ts` (`POST /api/apps/<id>/start` and `/stop`), `src/apps-state.ts` and `src/app-row.ts` (a start that failed, and the app's own log), `src/apps.ts` and `src/apps-cli.ts` (one shared log line), `src/cli.ts` (the same line) |
| 2, beside T04 | **T10** jobs cannot reach the apps | `test/apps-job-ports.test.ts` | `src/apps.ts` (the ports), `src/egress-proxy.ts`, `src/eva-runner.ts`, `src/coding-agents.ts` (Codex) |
| 3, then | **T05** the page | `web/src/apps-page.ts`, `test/apps-page.browser.mjs` | `web/src/app.ts` (route), `web/src/dashboard/shell.ts` (link), `web/src/i18n.ts`, `docs/STYLE-GUIDE.md` |
| 3, beside T05 | **T06** idle stop | `src/apps-idle.ts`, `test/apps-idle.test.ts` | `src/apps-cli.ts` (`nerv apps idle <id> <minutes>\|always`), `src/apps-launchd.ts` (the idle stop's own conditions), `src/cli.ts` (starts and ends the timer with the service) |
| 4, then | **T07** Update | `src/apps-update.ts` (the job), `src/apps-update-record.ts` (its record, the list of made folders, its launchd file), `src/apps-launchctl.ts` (moved out of `src/apps-launchd.ts`, so the job uses the same calls), `test/apps-update.test.ts` | `src/apps-launchd.ts` (starts the job), `src/apps.ts`, `src/apps-state.ts`, `src/apps-lock.ts`, `src/app-row.ts`, `src/apps-api.ts` (`/update`, `/back`), `src/apps-cli.ts` (the job's own entry), `web/src/apps-page.ts`, `src/apps-view.ts` |

- Registrations, fingerprints and idle times live in `apps.json` in NERV's home (mode 0600), not in `config.json`: `src/config.ts` and `src/runtime.ts` stay untouched. A file that cannot be read starts nothing and says so.
- T03 puts every field and state of the row in `src/app-row.ts` at once (the update mark, the idle time and `busy` too), so T05 needs nothing from T06; T04 added two, the failed start and its log.
- T05 also waits for the compact card in Bricks (bricks:F-006-T27); T06 does not.
- The idle time is set with the command, not on the card: the approved drawing has no control for it. "Put back" uses the place of Update.
- Tests use the stand-in and fakes for `launchctl`, `lsof` and `git`, given to the functions as arguments. The one run with the real launchd is T04's, with the label `com.voidbrain.standin` and a scratch home folder.

Reconsider when an app needs another machine (Grover), a second person uses this Mac, or an app must open on the phone.
