# Web terminals, the Coding page and what moves over from herdr (F-174-T01)

Status: **approved by the owner** (2026-12-09, 2026-12-15 and 2026-12-22, answers at the
end). Owner direction 2026-12-03 ("part of the porting of herdr, with
windows with magnetic borders"; "drag and drop in future terminal in browser for path") and 2026-12-04 (live coding
gets its own page). This is stage 3 of [coding jobs](coding-jobs.md), which left web terminals out of scope. The
Coding page is built (F-174-T11). The terminals are built (F-174-T02) and open only inside the guard of section 2
(F-174-T29).

## 1. The Coding page

NERV's pages become Home (`/`), Dashboard (`/full`), Workshop (`/workshop`) and **Coding (`/coding`)**. Blueprints,
FPVBuddy and Grover get no page: chat cards link to each project's own app (coordinator `docs/DOMAINS.md`).

| On `/coding` | From |
|---|---|
| The coding job list (running, waiting, finished) and its start, stop and follow-up cards | the Dashboard's Coding jobs card (F-090-T12) |
| The job view: live output, PR state, checks, review comments, diff, changed Markdown, worktree tree | coding-jobs.md stage 2 |
| Terminal windows (section 2) and their layout (section 4) | new, replaces herdr panes |
| Agent status, last report line and the usage bar on each agent window (F-174-T05, F-170-T06) | herdr's pane header |
| Later: folder tree and code viewer, git graph, language servers (F-174-T07 to T09) | the owner's 2026-12-04 editor choice |

The Dashboard keeps how many jobs run, wait and failed (F-216-T05) and one line per running job (agent, step, state), all
links to `/coding`; the full card moves.

Built in F-174-T11 (2026-12-14): the route, its nav entry, the job list and job view moved, and the Dashboard's lines.

### A path that NERV does not show (B-655)

A path pressed in a terminal, or a link in a shown file, may lead where NERV shows nothing: a hidden folder, one outside
the home folder, a file that may hold keys. NERV goes on refusing it, and offers "Show in Finder" beside the reason.

- The base runs `/usr/bin/open -R` with the real path, without a shell. `-R` only selects: nothing is opened or started.
- The button comes only to a dashboard sign-in in a browser on this very Mac, by the same test as an unguarded terminal
  (`onThisMac`), and only when the base is a Mac. A paired phone, a browser elsewhere and the admin token get neither the
  button nor the request. A path of another computer never gets that far.
- The answer is the same whether or not a closed path is there, so it tells nothing about a closed folder. No path is
  written down.

## 2. Transport: a pty per session, on the owner's base only

- **Terminal host.** A process of its own owns every pty, so a crash in it ends the terminals, never the service
  ([runtime boundaries](runtime-boundaries.md): process isolation for risky code). On the owner's Mac it is a launchd job
  that the service joins over a socket both sides must prove a secret on, so terminals go on through an update, a restart
  or a crash of NERV ([Terminals that go on through an update](terminal-host-job.md), F-174-T72). Elsewhere, and with
  another data folder, it is a child of the service (`src/terminal-host.ts`) on a private pipe and ends with it.
  `nerv service stop` and uninstall end every terminal and what runs on it, also programs that ignore the hang-up; so do
  Close and the shell's own exit. Before that they name the terminals with a working agent and ask (section 2, "Before a
  working agent ends"). A small shell script stays behind each shell as the
  terminal's first process, because macOS takes the terminal's name away from what is left once that one ends. Limit: a
  program that left the terminal by itself (`setsid`, a daemon) goes on.
- **Before a working agent ends** (F-174-T51). `nerv service stop`, `uninstall`, an owner's `nodes lifecycle-apply` of
  either and `kaji promote` ask the running service in which terminals an agent works, name them and go on only after a
  yes typed in that terminal; so do `nerv update`, `nerv service restart` and `nerv service move` where the terminals end
  with the service (another data folder than the default one). On the owner's Mac those three leave the terminals running
  and ask nothing; an update that could no longer show them asks as [decided there](terminal-host-job.md) ("Protocol").
  Quiet counts as working, since it does not say which; an agent that waits for its owner, or has ended, does not. A
  terminal has no time limit, so nothing waits for one. When coding jobs were waited for in between, agents that began
  meanwhile are asked about too. That question stands for 5 minutes, as no coding job starts meanwhile: then it is a no, and
  `nerv update --cancel-drain` ends it at once. Where nobody can answer (Update now, the update of the night, `--background`, a script)
  it is a no: nothing is stopped, and the inbox or the command says which agents. The same goes for a service that does
  not answer: then every open agent terminal counts.
- **Memory.** The host reads a shell only as fast as the slowest page takes its output, so a flood is held back, not kept.
- **After a restart of NERV** each window joins its terminal again by itself. After a restart of the Mac the terminals
  have ended; the saved layout shows them closed, with a Reopen button for the same folder (section 4, F-174-T03).
  A window that ran an agent offers to continue its conversation (F-174-T51, section 4).
- **The pty itself.** Node has no pty. Options, for the owner (question 1):

  | Option | For | Against |
  |---|---|---|
  | **A. `node-pty` in the terminal host (recommended)** | Real resize (full-screen programs such as Claude Code and `vim` need it), exit codes, used by VS Code | A native dependency: built or fetched at `npm ci`, again on each Node upgrade; a failed build disables terminals only (the host does not start; doctor says why) |
  | B. `/usr/bin/script` as the pty wrapper | No new dependency | No resize; its arguments differ on macOS and Linux; full-screen programs draw wrong |
  | C. tmux control mode | Sessions survive a service restart | tmux is not installed on NERV-01; a second program to install and update |

- **The shell.** The owner's login shell (`$SHELL -l`) as the owner's user, in a folder chosen from: an allowlisted
  repository's worktree, a coding job's worktree ("open in a terminal" on the job view), or the home folder. The
  primary checkouts and `~/.nerv-app` are offered read-only once the guard is there, and never used as a default.
  From the Files window (F-174-T66) also any folder its tree may show: the page names a listed folder and the way from
  there, the base finds the real path by the rules of `src/files.ts` and refuses the rest, and the same guard holds. A
  folder inside a primary checkout is marked read-only, however it was reached. No agent's button opens there.
- **The first line in a job's folder** (F-174-T89). A plain terminal in a coding job's worktree starts with one line in
  the owner's language: the step, whether the agent still works or how its newest run ended, the PR NERV has for it, and
  that `claude` starts Claude there, when it is installed. NERV puts it before the shell's output in what the page is
  sent, so the shell never gets it: it is not run and not in the history. It holds only what NERV recorded, without control
  characters, and tells how things stood at the opening. A page that connects again sees it in its place, once; after
  a restart of NERV, whose kept output comes from the terminal host, it is gone.
- **The guard** (F-174-T29, answer 6). A macOS sandbox around every terminal refuses writes to `~/.nerv-app` and the
  primary checkouts, also after a `cd` from another folder; what a worktree needs of its repository's `.git` stays
  writable. It stops mistakes; it is not a wall against a program that asks another app to write or read. Without it NERV
  refuses every terminal and says why. Built in `src/terminal-guard.ts`:
  - From a worktree, commit, branch, new worktree, fetch and push work. Refused: `git pull` in a primary checkout, its
    files, hooks, git config, index and `main`, and so also what writes that config from a worktree (`git push -u`). A
    new branch gets no upstream (`branch.autoSetupMerge=false`, set for these terminals only); `git push origin <branch>`
    works. The files that tie an existing worktree to its repository cannot be pointed elsewhere, because another
    folder's config and hooks would then run in the owner's own shell. For a refused command: the Mac's Terminal app.
  - NERV's data folder (`~/.nerv`: tokens, keys, conversations) is closed for reading and writing to everything that
    runs inside the guard, so a lost phone that may type does not open NERV's token from the terminal itself. Known
    limit: a terminal can have something started outside the guard (a launchd job, a start-up file of the shell, another
    app), and that can read the data folder as well as write to it. The cost: `nerv` commands do not work in these
    terminals.
  - macOS lets nothing with raised rights start inside a sandbox: `sudo`, `ps` and `top` answer "Operation not permitted".
  - `.git/packed-refs` has to stay writable, so a program that edits it by hand can move `main`. After each terminal NERV
    compares `main` with where it was; when it moved to a commit `origin/main` does not have, the page and the ledger
    name the checkout.
  - No signal leaves a terminal: what runs in it can stop its own jobs, and no process outside, the owner's others
    included, so nothing in it can stop or disturb NERV's service.
  - macOS starts no sandbox with other rules inside this one (tried 2026-12-23: "sandbox_apply: Operation not
    permitted", exit 71). An agent that puts its own sandbox around each command starts, but its commands fail there.
  - Codex and agy hand their work to a shared server on the Mac when one runs. One started outside the guard works
    outside it, so the launch buttons start them without it (`--no-daemon`, `--no-server`). For a plain `codex` typed by
    hand the profile refuses the socket of Codex's server. For a plain `agy`, whose server has a changing port, the
    terminals set `AGY_ENABLE_SHARED_SERVER=0`: the name is in agy 1.6.2 itself, not in its help, and its effect is not
    tried. Whoever changes that variable, or gives Codex another server's address, is at the known limit: a program that
    asks another app to write or read. Codex's second socket (`ipc`) is closed as well.
  - OpenCode 2.1.2 does the same with a background service. The files with that service's address and password are
    closed for reading and writing, in OpenCode's state and config folders, and so is its port, for connecting and for
    listening: the fixed one, the one the owner set there, the one a running service wrote down and the one another
    version counts from its name. A port below 1024, one of the web's say, is closed on the Mac's own address only
    (`localhost`), so a service there that also listens on the network address is covered by its files alone; the page says so. A plain
    `opencode` therefore finds no service and starts none that lasts; by its program's text it gives up with a timeout.
    The page says to use `opencode --standalone`, whose own server has a free port and ends with it; its launch button
    always does. A port changed, or another version's service started, while a terminal is open is closed from the next
    terminal on. Read in the program, tested with a stand-in service, not tried with OpenCode itself.
  - Claude Code 2.1.357 has a background service for sessions started with `--bg` or in its agent view. Its sockets
    (`cc-daemon-<number>`) and its folder (`daemon` in Claude's own folder, with its key and its jobs) are closed.
    **Known limit: the agent view and `--bg` do not work in NERV's terminals.** Tried with the real program and only
    these rules: `claude -p` answers; its window opens as far as the question whether to trust the folder, not further.
  - None of these sockets, files and folders, nor a folder above them, can be renamed, moved or linked from a terminal,
    because the rules go by the name. Codex and Claude cannot replace an old socket of theirs there either.
  - Gemini's and Qwen Code's help name none; their programs were not read.
  - Codex's window (F-174-T12) gets a tighter one, because Codex's own sandbox cannot start inside another: writes only
    in the chosen worktree, that repository's git data, Codex's own folder and the temporary folders. Codex's network
    block for its commands is lost with its sandbox (owner 2026-12-22: "1a"). Its shell starts there too, so zsh says
    once that it cannot write its history file.
  - The launch buttons (F-174-T12) type one of the fixed commands of `src/terminal-agents.ts` into a login shell and
    never a text the page sends. The first time it waits for the owner's Enter; once run unchanged it starts by itself
    on this base. What the owner types before the command stands there cancels it: nothing joins it in one line, and
    the page says that it was not typed in. It is typed only at a prompt, when the shell asks for paste marks (mode
    2004), so an ordinary question of a start-up file does not get it. **Known limit:** a question that itself asks for
    paste marks (zsh's `vared`, or one after a program that left mode 2004 on) still gets the command, and Enter on it
    then counts as a run. A shell that asks for none within 10 seconds (macOS's own bash 3.2) gets no command, and the
    page shows it for the owner to type.
  - The conversation ID that some of these commands end with (F-174-T51) is checked against its program's own form
    before it is part of the line; "run once" counts for the button, whatever the ID.
  - "Run once" counts for the whole base: a later press in a coding job's worktree starts the agent at once, with
    whatever project settings that job left there.
  - NERV passes no key to that shell, but a key that the owner's own shell start-up files export does reach the agent,
    as in any terminal: "only the subscription" holds only without one.
- **Without the guard** (F-174-T73, answer 8), for work on NERV itself. A second choice beside the launch buttons, behind
  a question that says what it means; never the first, never remembered, and Reopen gives a guarded one. `nerv` commands,
  `git pull` in the primary checkouts, `sudo`, Claude's agent view and `--bg` work there.
  - A plain shell only: the launch buttons' commands are made for the guard (Codex's switches its own sandbox off).
  - **The person at the Mac says yes to each opening.** A sign-in on the page alone is not enough. The service asks (`src/owner-confirm.ts`), never the page, with the dialog of macOS itself (LocalAuthentication:
    Touch ID, an Apple Watch that is set up for it, or the Mac's password), which no program can answer; NERV never sees
    what is typed. It runs with `osascript`, which every Mac has, so nothing is installed. No yes: the screen is locked,
    another user is in front, or a minute goes by. One question at a time, and the dialog and the page show the same four
    digits, so a question that is not of the owner's page is seen as such. The service makes them, new for each question,
    and the question counts once, for the sign-in that asked. After one without a yes the next waits ten seconds. A page
    that signed out or left before the yes gets nothing. A base that is no Mac opens none.
  - The yes counts for the tab that asked, in its memory only: it stays while the owner goes from page to page there
    (B-646) and ends with the sign-in. A reload, the old dashboard, another tab or a restart of NERV asks again
    before the terminal is shown, and only when the owner presses for it. "Open a terminal here", the saved SSH hosts and
    the launch buttons stay guarded: one without the guard opens in a listed folder only.
  - It reaches NERV's program and data, keys and ledger included; the page says so before it opens.
  - The service lets it open, be shown and be typed in only for a dashboard session on the Mac itself: the connection
    comes from the loopback address, under a loopback name, from this base's own page, with no header that a proxy adds
    (`tailscale serve` passes every client on from 127.0.0.1). Checked at the opening, at the ticket and at the socket.
    A paired device, a page under the tailnet name, the admin token, a coding job and a model are refused. Elsewhere it is
    named with Close only.
  - Its window says so all the time, in words. The ledger's `terminal.open` has `unguarded`. The mark is kept in SQLite,
    not taken from the terminal host's note, so it stands after a restart of NERV.
  - `main` is not compared after it: moving it is what it is for.
  - **Known limits.** Someone who can already run programs as the owner outside the guard needs no terminal. The dialog
    names `osascript`, not NERV. A guarded terminal can write `~/.zshrc`, and the shell without the guard reads it at its
    start: look at it first when something odd ran in a guarded one. A port passed on by `ssh -L` looks like the Mac itself, and needs a login on it. A version of
    NERV from before this one, put back by a rollback, does not know the mark: close these terminals first.
- **The environment.**
  Only the coding jobs' allowlist (`PATH`, `HOME`, `LANG`, `TERM`,
  the agents' own config folders); NERV's own secrets and variables are never passed.
- **Limits.** At most 24 terminals per base (8 until 2026-12-25, F-174-T74). A terminal ends when its shell exits or the owner closes it; there is no
  idle kill (an agent may run for hours). Each keeps the last 2 MB of output in memory only (256 KB until B-647-T05), so a reload or a second
  device redraws it: 10,000 lines of a build's output, about 4,000 of Claude Code, which draws much of its output again
  and again. After a restart of NERV it is the 256 KB that the terminal host kept; nothing of a terminal's output is written to disk.

## 3. Sign-in, the gate and the ledger

- **Local only.** Terminals open only on the base serving the page. No terminal is opened, relayed or listed over the
  Kaji line or from another base; a remote worker's shell is out of scope.
- **Sign-in.** The same session as `/full`. A browser cannot send an `Authorization` header on a WebSocket, and
  browser socket tickets do not exist yet (`src/socket.ts`). So: the signed-in page asks
  `POST /api/terminals/:id/ticket` (bearer session) for a single-use ticket that lives 30 seconds, then opens
  `GET /terminal?ticket=…` as a WebSocket. The upgrade checks the ticket (constant-time, then deletes it) and that
  `Origin` is this base's own dashboard origin; anything else gets a 401 before the socket opens.
- **Paired devices.** A paired phone may open a terminal and type (answer 5), with the same ticket and page rule. The
  ledger names the phone; removing it in Settings ends its connection at the next key, or within 10 seconds. The admin
  token opens none directly. It can make a login code and with it a dashboard session, which may.
- **The gate.** Opening a terminal is an owner action, `terminal.open`, through `Ledger.propose` and
  `Ledger.authorize` like every other. The signed-in owner's click is the approval, with no card (answer 2). Keystrokes are the
  owner's own input on an open terminal and are not gated one by one; a terminal is never opened by a model, a pilot
  or a scheduled job.
- **Ledger.** `terminal.open` and the event `terminal.closed` with the folder, the device, start and end, exit code and the byte
  counts in and out. Never what was typed or shown.
- **Redaction.** Redacting the live byte stream
  breaks full-screen programs (escape sequences, a secret split across redraws) and hides from the owner what their
  own shell printed. So (answer 3) the live window is not redacted; everything a terminal shows elsewhere
  (the last line on a window header, the Dashboard line, any summary) goes through `redactOutput`
  (`src/coding-job-output.ts`), as the job view does.

## 4. Windows with magnetic borders

- **Free windows** on `/coding` at a width of 720 px and more. A window moves by its title bar and resizes from its
  edges and corners; the smallest window is 320 × 200 px.
- **Snap.** An edge within 12 px of a page edge or another window's edge snaps to it. Two windows that share an edge
  resize together when it is dragged (the herdr split). Windows never overlap after a snap; a drop that would overlap
  moves to the nearest free place.
- **Tiling.** Three presets on the toolbar: one, two side by side, two by two. They fill the page and snap.
- **Keyboard.** A focused window moves with Alt+arrows (16 px) and resizes with Alt+Shift+arrows; Alt+1…4 picks a
  preset. Escape returns focus from the terminal to the window frame. Every control has an accessible name.
- **Saved layouts.** Per device (the paired device's id) and set of screens (F-174-T46), in NERV's SQLite: each
  window's folder and rectangle as fractions of the page, saved a second after the last change and restored on load.
  Terminals that ended are restored as closed windows with a Reopen button, never reopened by themselves.
- **Phone** (below 720 px): no free windows; one terminal at full width with a tab per terminal. The phone never
  changes the desktop's saved layout.
- **Reduced motion:** no snap animation.
- **Bricks first.** The browser terminal (a wrapper of a terminal emulator such as xterm.js, its tokens from the
  style guide) and the magnetic window layout are new Bricks components, recorded as 🧱 bricks:F-037-T01 (`bx-terminal`) and
  bricks:F-037-T02 (`bx-window-layout`) and built there before F-174-T02 and F-174-T03. NERV keeps the socket, the data and the page.

## 5. Drag a file for its path

A browser never gives a page the absolute path of what is dropped from Finder: it sees only the name, size and date of a
file, and the names in a folder.
So, by source:

- **From NERV** (a file in the tree view): the drag carries NERV's own path in a private data type, and the drop pastes
  it quoted. No question. The file's menu does the same without a mouse, in the terminal used last (F-174-T85).
- **From the Mac** (answer 4; B-654): the base looks for what was dropped in the terminal's folder, Desktop, Downloads,
  the allowlisted repositories and Documents (owner's yes, 2026-12-24). One match pastes its quoted path, several offer a
  choice in that order, none says so. It works when the browser runs on the base itself. A drop on a terminal uploads
  nothing; a drop on a folder of the tree uploads into it (F-174-T67); on the file viewer it only opens the file.
  - **A file** is told by name, size and modification time. **A folder** is told by its name and at most 30 names in it,
    hidden ones left out; the page reads and sends nothing else of it. Another folder can be alike, such as `src` in
    another worktree. So a single match pastes without a question only when Spotlight names it and no other folder of that
    name anywhere on the Mac; in every other case, and for an empty folder, the owner is asked with its path. That there
    may be others is said, never where. A copy that Spotlight does not list, as in a hidden folder, stays unknown.
    Files and folders dropped together paste in their order.
  - **Spotlight first**, on a Mac: `mdfind`, started without a shell, names what has exactly that name. Only what lies in
    the folders above and still matches is offered. It gets 1.5 seconds. It may be off or not know a new file: when it
    gives no match, NERV walks through the folders. A match ends the search, so a second copy of a file, with the same
    name, size and date, that Spotlight does not list yet is not offered.
  - **The walk** goes through all folders side by side, each from its top level down. Each has an equal share of 400,000
    entries, and what the small ones leave goes to the others, so a huge folder takes nothing from them. The whole search
    stops after 4 seconds and says so.
  - **What stays closed**, for both: hidden folders, `node_modules` and `~/Library`; no link is followed. Of the home
    folder only what lies directly in it counts. Desktop, Documents and Downloads are searched also when a cloud drive
    keeps them (their real path is then in `~/Library/CloudStorage` or `~/Library/Mobile Documents`), and the path pasted
    is the short one, `~/Desktop/…`. The search opens no file, so it downloads none from a cloud drive; macOS may fetch
    the list of names of a folder that is not on the disk yet.
  - A folder that macOS does not let NERV read is named in the window. One that does not answer within a second is left
    out and named apart; the others are searched all the same. The search runs in a process of its own that ends with it,
    so a dead disk holds nothing of the service.

**A file's name is another person's text** (F-174-T04). A path with a control character, a line break, an escape
sequence or a sign that is not seen or reorders text is refused, never cleaned. The quoting has one form for every shell
(each quote, backslash and "!" stands outside the quotes), since another shell may run in the terminal than the login
one. Quoting alone does not protect: macOS's bash 3.2, with no language set, takes the bytes of an accent as the key
"expand this line", and on 2026-12-24 a well quoted name ran its command there with no Enter. So a path is pasted only
between paste marks, to a program that asked for them, as zsh and the agents do; any other gets nothing, and the window
says so.

The drop never presses Enter: it pastes, quoted for the owner's shell, and the owner runs it.

## 6. What moves over from herdr

| herdr | In NERV |
|---|---|
| Panes and splits | Terminal windows with magnetic borders (section 4, F-174-T03) |
| An agent's status and last line on its pane | Agent window header: status and last report line, redacted (F-174-T05) |
| The usage bar | The header usage bar (F-170-T06) on the page and per agent window (F-174-T05) |
| The Coordinator panel (coordinator:F-026-T06) | Superseded by F-174-T05 and the agents panel (F-174-T07) |
| Saved workspace | Saved layouts per device (section 4) |

**How an agent's window knows** (F-174-T05). The base reads only the terminal's output, in memory, and the terminal host
names the program in front. *Working*: the agent wrote by itself in the last 3 seconds; the answer to a key or a resize
does not count. *Waiting for you*: it gave a sign, which is a terminal bell, a notification sequence (OSC 9, 99 or 777)
or a title that says so, and since then the owner did not answer and it wrote nothing new. *Quiet*, with the time from
the first minute on: neither. Silence does not say whether it thinks, runs a long command, is done or asks without a
sign. When the shell is in front again the agent has ended, and the window is a plain terminal. The line is the window
title the agent sets, redacted and cut to 120 characters; an agent that sets none shows no line. A page hears of a
change at most about three times a second, and always of the last one. The bar is the shortest window of its provider
that still holds, from the header's reading and with its age from 15 minutes on, or the limit once one is reached.
Readings do not record their account: when two of one provider contradict each other (a window with two resets), the
terminal shows no bar. Two accounts whose windows never overlapped are not noticed. No real agent was run to build this;
which signs each agent really gives is the owner's check, F-174-T06.

**Continue the conversation** (F-174-T51). A window that ran an agent and whose terminal ended offers "Continue the
conversation" and "Start new". Nothing continues by itself, and never "the last conversation" (`--continue`, `--last`):
with two windows in one folder that can be the wrong one. NERV chooses the ID when it starts the program and keeps only
the ID, with the saved window and in the terminal host's note; it opens none of the programs' saved conversations. Each
program was tried once on 2026-12-27, in an empty folder with one short prompt:

| Program | Start | Continue | A conversation it does not find |
|---|---|---|---|
| Claude Code 2.1.358 | `--session-id <uuid>` | `--resume <uuid>` | says so and ends; the window says it too |
| Qwen Code 1.0.0-preview.2 | `--session-id <uuid>` | `--resume <uuid>` | shows its own list, with none in it; the window says it |
| OpenCode 2.1.2 | `--session ses_…` | the same | opens an empty one without a word; the window warns of that beforehand |
| Codex 0.171.0-alpha.13.2 | takes none | `codex resume <uuid>` | not offered |
| agy 1.6.4 | takes none | `--conversation <uuid>` | not offered |

Codex and agy print their ID only when the owner ends them, so never when a terminal ends under them, and any program in
the terminal could print the same line: NERV does not take an ID from what a terminal shows. Their windows say that the
conversation is not known and offer to start new. A folder that is gone is said, and nothing starts. A conversation that
is open in one terminal does not open in a second one. **Known limits:** the ID is that of the conversation the window
began with, which the window says: after `/clear` or `/resume` inside the program, or another start of it in the same
shell, that one is continued. The start command run again from the shell's history is refused by Claude Code, because its
ID is taken. A conversation in which nothing was ever asked may not be found.

herdr is retired after the owner's check (F-174-T06: two terminals side by side, a dropped path, the layout back after
a reload).

## Owner answers

1. **The pty:** `node-pty` in a separate terminal host process. 2026-12-09 in chat: "node-pty ok"; 2026-12-15: "a".
2. **Opening a terminal:** the signed-in click is the approval, no card. 2026-12-09 in chat: "terminals id say yes";
   confirmed 2026-12-15.
3. **Redaction:** the live terminal is not redacted, everything shown elsewhere is. 2026-12-09, the same "yes";
   2026-12-15: "only outside the live terminal".
4. **A file dropped from the Mac:** found on the base by name, size and date. 2026-12-09, the same "yes"; 2026-12-15:
   "but if dragged in file viewer can upload", so a drop on the folder tree uploads (F-174-T13). For the viewer the owner
   replaced this on 2026-12-23 ("ok"): a drop there opens the file read-only (F-174-T50).

5. **Paired phones** (F-174-T28). 2026-12-22 in chat: "4 type": a paired phone may type; the recommendation, watching
   only until switched on, is declined.
6. **`~/.nerv-app` and the primary checkouts** (F-174-T28). 2026-12-22 in chat: "3 y": a sandbox refuses writes to them,
   in every terminal (F-174-T29).
7. **Codex**, whose own sandbox cannot start inside another. 2026-12-22 in chat: "1a": the window of the Codex button
   runs with Codex's own sandbox off, inside a tighter guard (F-174-T29).
8. **A terminal without the guard** (F-174-T73). 2026-12-25 in chat, on the protected folders: "we did to avoid
   unintentional actions but this must not block working and migration"; on Claude's agent view and `--bg`: "can raise".
