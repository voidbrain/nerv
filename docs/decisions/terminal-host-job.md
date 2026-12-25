# Terminals that go on through an update (F-174-T72)

Status: **design, reviewed for security in a fresh context on 2026-12-25 ("sound with changes"); its nine points are worked in below. Built on 2026-12-25; what was decided while building is in "As built".** Owner 2026-12-25 in chat: "An update or restart of NERV ends every terminal: can we do something? keep / save / restore?" It replaces one choice of [Web terminals](web-terminals.md), section 2: the terminal host as a child of the service, on a private pipe.

## What changes for the owner

| | Today | After |
|---|---|---|
| `nerv update`, Update now, a restart or a crash of the service | Every terminal ends | Every terminal goes on; the page joins it again |
| An update that changes the terminal host itself | Every terminal ends | The running host stays with its terminals until they end; it is replaced when none is left |
| Close, the shell's own exit | Ends that terminal | The same |
| `nerv uninstall`, and `nerv service stop` | Ends every terminal | The same |
| A restart of the Mac, a crash of the host | Ends every terminal | The same; F-174-T51 offers to continue the conversation. After a crash of the host alone, only a program that left its terminal by itself (`setsid`, a daemon) goes on, as after Close |

The update that brings this still ends every terminal, once. Going back to an older version leaves a host that this version cannot reach: `nerv service stop` before going back ends it.

## Shape

- **A launchd job of its own**, `com.voidbrain.nerv-terminals`, only for the default data folder; a service with another `NERV_HOME` keeps the child on the pipe, so it can never touch the owner's host. From a plist in the data folder (`terminals/agent.plist`, not in `~/Library/LaunchAgents`: nothing starts it at login). `RunAtLoad`, no `KeepAlive`, `Umask` 63 as the service has. The service loads it when the first terminal opens, never before. A job of its own, because the service's updater looks at the service's descendants and launchd ends its process group.
- **Loading it.** A job that has finished stays loaded, and a second `bootstrap` then fails. So the service reads the job's state first: with a process it joins, never `bootout`; loaded without one, `bootout` and then `bootstrap`.
- **Its own copy.** An update replaces the install folder. The host therefore runs from `terminals/host-<version>/` in the data folder: the few source files it imports and `node-pty` with its helper, copied when it is started and named by a hash of their content. It is copied to a temporary folder and renamed, so a half copy is never used. Old copies go when no host runs from them.
- **It ends by itself** one minute after its last terminal ended, only when no output and no exit waits to be taken over. With something waiting it stays, for 24 hours at most. Before it ends it says goodbye and takes no more requests; an opening that crossed with it is sent again to a new host.
- **On SIGTERM** (the end of a Mac session, a `bootout`) it hangs up every shell and ends what ignored it, as today when the pipe closes, within the 5 seconds launchd gives.
- **The service is the only client.** One connection at a time: a new one that has proven itself replaces the old.

## The channel, and why a socket is acceptable now

The pipe was chosen because any program of the same user can open a socket. That stays true, so the socket alone gives nothing:

- A Unix socket `terminals/host.sock` in NERV's data folder (folder 0700, socket 0600). The guard closes the data folder to everything in a terminal. The profile gets one more rule, `deny network-outbound` to that path, because a connection to a socket is not a file read; a test connects from inside each profile and must fail.
- **Both sides prove a secret.** 32 random bytes in `terminals/secret` (0600), new at each start of the host, written beside and renamed before it listens; a socket file left by a dead host is removed first. Each side sends a random challenge; each answers with HMAC-SHA256 over a fixed word for its role, both challenges and the protocol number, compared in constant time. The role word stops one side's answer from being sent back as the other's. Nothing else is read before that, a line is at most 1 KB until then, and a connection that has not proven itself in 2 seconds ends. At most 4 wait.
- **Who can still get in:** a program of the same user outside every sandbox, which can read the secret. It can already read `~/.nerv/token` today, make a login code with it and open a terminal through the page. The socket gives it nothing new. It does skip the ledger, so a terminal opened there would be missing from it: the host tells the service of every terminal it holds at the join. One the service does not know keeps running and is never shown: the page names it, with Close, and the ledger gets a line. It is not ended by itself, because a database put back from a backup would make every real agent unknown. The id is saved before the opening is sent, so a crash between the two leaves none unknown.

After the proof: frames with a length of 4 bytes, at most 1 MB, a kind, and either JSON or bytes. An unknown kind or a longer frame ends the connection, never a terminal.

**A small base never changes**, whatever the protocol number: hello, proof, list, close, end all, and taking over an exit. The number is in the hello and in the proof; for the base the proof is made with the number the host names.

## What the host keeps, in memory only

Per terminal: its id, the pty, size, program in front, the last 256 KB the service has taken over, what it has not taken over yet, the byte counts, and a small note the service gave at the opening (folder, label, agent, device, start, ledger id, where `main` of the primary checkouts pointed; at most 16 KB), which the host never reads. The agent's typed command is not in it: a command that still waits to be typed when the service goes is not typed later.

**Nothing is lost while the service is away.** Output waits in the host as it does today for a slow page: above 512 KB the pty is read no further and the program waits. An exit is kept with its code until the service has taken it over. **At the join** the host sends each terminal with its note, its state and its kept output, then goes on from the first byte not taken over. The service confirms a byte only after it is in its own memory, so a crash repeats some output to no page and drops none. A terminal rebuilt at the join counts as already shown (`joined`): else the page's emulator would answer the old questions in the kept output, and the answers would be typed into the agent.

## What the service does

- **It leaves or it ends.** The service cannot tell why it is stopped: every way arrives as the same signal. So a signal always means *leave*, and *end* is asked before it:

  | Way | |
  |---|---|
  | `nerv update`, Update now, the update of the night, `nerv service restart`, a crash, a signal, `POST /api/stop`, `nodes lifecycle-apply` run by the updater | leave |
  | `nerv service stop`, `nerv uninstall`, `nodes lifecycle-apply` with stop or uninstall run by the owner, `kaji promote` | end |

  For *end* the command asks the running service, on a route for the admin token only: it refuses new openings, ends every terminal, waits until each end is in the ledger, and answers; then comes the `bootout`. When no service answers, the command joins the host itself and ends all; the exits wait for the next service. The updater says *leave* itself, since it uses the same stop plan as the owner.
- **A lost connection is not a dead host.** The entries stay, the page says "Joining again", and the service tries again with growing pauses. An end with exit code `null` is written only when launchd says that the job has no process, or when the host that answers has another instance id than the one joined before. A service that was replaced by a newer one writes no ends.
- **At its start** it joins a host that runs, before it answers any page, for at most 3 seconds. Terminals whose folder is no longer offered go on; nothing new opens there. A device that is no longer paired cannot join a terminal: its session has gone, as today.
- **The ledger.** `terminal.closed` is written when the exit arrives, also after a restart. The ids of open terminals are kept in the database, so that a terminal lost with the Mac or the host gets its end with exit code `null` at the next start. The byte counts of one lost that way are unknown and say so.
- **Protocol.** The hello carries one number. A service that finds a host of another number leaves its terminals running: with the base it lists and closes them, and says on the page that they cannot be shown. New terminals are refused with that reason until the old host has ended. `nerv update` in a terminal compares the numbers before it starts, names the terminals concerned and asks; an update nobody can answer (Update now, the night's, `--background`) waits for a later time and says why. The number changes only when the frames do.
- **Without launchd** (Linux, tests) the host stays a child on the pipe, as today.

## What stays

The guard, chosen per terminal when it opens; one-time tickets; the page's sign-in; `terminal.open` through the gate; nothing typed or shown on disk or in a log. A guard rule added by an update holds from the next terminal on, as is said there today for a changed port.

## As built

`src/terminal-host-server.ts` is the host, `src/terminal-channel.ts` the socket and the proof, `src/terminal-host-link.ts` the service's side, `src/terminal-launchd.ts` the copy and the job, `src/terminal-end.ts` what a stop does, `src/terminal-update.ts` the question before an update. Where the design was silent, or the plain reading was less safe:

- **The service joins once it has its port**, not before: a second `nerv start` by mistake would else take the terminals from the service that runs. Until the join, or its 3 seconds, the terminal routes wait, so no page gets an answer before it.
- **launchd that gives no answer proves nothing.** Only "no process" and another instance id write an end; a failed `launchctl` counts as a host that may live. While NERV joins again it opens nothing, and a page that asks for a terminal the database has as open is told to wait, not that it ended.
- **An end reaches the ledger once.** The ledger line and a mark on the kept id are one transaction, so an exit the host hands over again after a crash is not written twice.
- **`nerv service stop` claims nothing it has not seen.** When not every terminal ends within 5 seconds, the route answers with an error, no end is invented, and the command ends the host itself after the stop. When it ended shells whose exits no service has taken over, the host stays up with them, without a shell, for a day at most; the next service takes them, or `nerv uninstall` ends it.
- **An unknown terminal** has its output read and thrown away, so its program does not stop at 512 KB. The programs of a host of another number do wait there: taking output is not in the base.
- **The default data folder is that of the account**, not of `HOME`, so a program with an invented `HOME` cannot reach the owner's job.
- **`nerv service restart` is new**: `launchctl kickstart -k`, which sends the signal and starts it again. `nerv service move` leaves the terminals too.
- **A killed host still takes its terminals with it.** macOS tells only the first process of a terminal, the small script that stays behind the shell. It sees that its parent is gone, hangs up what runs on that terminal, and a second later ends what ignored it. It finds them by the terminal's name, which it holds itself, so no other terminal and no reused process number is reached. For this the script runs in `/bin/zsh`: in `sh` a signal waits for the shell to end.
- **Close reads on.** A terminal whose output nobody takes over is held, and a held one never says its exit. Once hung up it is read to its end; above 512 KB nothing more is kept.
- **While NERV joins again** what is typed waits, in its order, until the host has sent all it kept; more than 256 KB is dropped whole. An opening without an answer fails when no host is reached in time. The host refuses an opening that would make its list longer than one frame.
- **`nerv service stop` of a service that is not loaded** counts as done, so the terminals end. When launchd does not say, or it is still loaded, it is refused as before.
- **The page** joins again by itself after 1, 2, 4, 8 and then every 15 seconds; Connect again does it at once. A window of a terminal that can no longer be shown is taken from the kept layout.

## Tests, failing first

- A real host with stand-in shells: the service is killed (`SIGKILL`) while a program writes numbered lines; a second service joins; every line is there once, in order. The same with a stop, and with 2 MB written meanwhile.
- A shell that exits while no service runs: its code reaches the ledger once.
- A wrong secret, an answer sent back, a late, a long and a fifth connection: refused, and the terminals go on.
- From inside the guard, both profiles: no connection to the socket, no read of the secret.
- An unknown terminal at the join goes on, is named with Close, and is never shown. A host of another protocol number is listed and closed through the base; a new terminal is refused meanwhile.
- The connection breaks while the host lives: the entries stay, it joins again, and the ledger has no end. A replaced service writes none.
- The last shell ends while no service runs, and the first service comes 2 minutes later (invented clock): output and exit code are there.
- An opening that crosses with the goodbye of an idle host opens in the next one. A finished job that is still loaded is loaded again.
- A cursor question in the kept output gets no answer after a join.
- SIGTERM to the host leaves no shell, also not one that ignores the hang-up.
- `nerv service stop` leaves no shell, no host and no socket.
- Once with the real launchd under a scratch label and a scratch home.
