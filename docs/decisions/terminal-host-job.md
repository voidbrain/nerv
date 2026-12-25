# Terminals that go on through an update (F-174-T72)

Status: **design, not built.** Owner 2026-12-25 in chat: "An update or restart of NERV ends every terminal: can we do something? keep / save / restore?" It replaces one choice of [Web terminals](web-terminals.md), section 2: the terminal host as a child of the service, on a private pipe.

## What changes for the owner

| | Today | After |
|---|---|---|
| `nerv update`, Update now, a restart or a crash of the service | Every terminal ends | Every terminal goes on; the page joins it again |
| An update that changes the terminal host itself | Every terminal ends | The running host stays with its terminals until they end; it is replaced when none is left |
| Close, the shell's own exit | Ends that terminal | The same |
| `nerv uninstall`, and `nerv service stop` | Ends every terminal | The same |
| A restart of the Mac, a crash of the host | Ends every terminal | The same; F-174-T51 offers to continue the conversation |

## Shape

- **A launchd job of its own**, `com.voidbrain.nerv-terminals`, from a plist in the data folder (`terminals/agent.plist`, not in `~/Library/LaunchAgents`: nothing starts it at login). `RunAtLoad`, no `KeepAlive`. The service loads it when the first terminal opens, never before. launchd ends what is in a job's process group with the job, so a child of the service, even a detached one, is not enough.
- **Its own copy.** An update replaces the install folder. The host therefore runs from `terminals/host-<version>/` in the data folder: the few source files it imports and `node-pty` with its helper, copied when it is started and named by a hash of their content. Old copies go when no host runs from them.
- **It ends by itself** one minute after its last terminal ended, with no service joined or with one that has asked for nothing.
- **The service is the only client.** One connection at a time: a new one that has proven itself replaces the old.

## The channel, and why a socket is acceptable now

The pipe was chosen because any program of the same user can open a socket. That stays true, so the socket alone gives nothing:

- A Unix socket `terminals/host.sock` in NERV's data folder (folder 0700, socket 0600). The guard closes the data folder to everything in a terminal. The profile gets one more rule, `deny network-outbound` to that path, because a connection to a socket is not a file read; a test connects from inside each profile and must fail.
- **Both sides prove a secret.** 32 random bytes in `terminals/secret` (0600), new at each start of the host. Each side sends a random challenge; each answers with HMAC-SHA256 over a fixed word for its role, both challenges and the protocol number, compared in constant time. The role word stops one side's answer from being sent back as the other's. Nothing else is read before that, a line is at most 1 KB until then, and a connection that has not proven itself in 2 seconds ends. At most 4 wait.
- **Who can still get in:** a program of the same user outside every sandbox, which can read the secret. It can already read `~/.nerv/token` today, make a login code with it and open a terminal through the page. The socket gives it nothing new. It does skip the ledger, so a terminal opened there would be missing from it: the host tells the service of every terminal it holds at the join, and one that the service does not know is ended and written down as an attack.

After the proof: frames with a length of 4 bytes, at most 1 MB, a kind, and either JSON or bytes. An unknown kind or a longer frame ends the connection, never a terminal.

## What the host keeps, in memory only

Per terminal: its id, the pty, size, program in front, the last 256 KB the service has taken over, what it has not taken over yet, the byte counts, and a small note the service gave at the opening (folder, label, agent, device, start, ledger id, where `main` of the primary checkouts pointed; at most 16 KB), which the host never reads. The agent's typed command is not in it: a command that still waits to be typed when the service goes is not typed later.

**Nothing is lost while the service is away.** Output waits in the host as it does today for a slow page: above 512 KB the pty is read no further and the program waits. An exit is kept with its code until the service has taken it over. **At the join** the host sends each terminal with its note, its state and its kept output, then goes on from the first byte not taken over. The service confirms a byte only after it is in its own memory, so a crash repeats some output to no page and drops none.

## What the service does

- **It leaves or it ends.** A stop for an update, a restart or a signal only closes the connection. `nerv uninstall` and `nerv service stop` ask the host to end everything first, and wait until every shell has gone, as today.
- **At its start** it joins a host that runs, before it answers any page, for at most 3 seconds. Terminals whose folder is no longer offered go on; nothing new opens there. A device that is no longer paired cannot join a terminal: its session has gone, as today.
- **The ledger.** `terminal.closed` is written when the exit arrives, also after a restart. The ids of open terminals are kept in the database, so that a terminal lost with the Mac or the host gets its end with exit code `null` at the next start. The byte counts of one lost that way are unknown and say so.
- **Protocol.** The hello carries one number. A service that finds a host of another number leaves its terminals running and says on the page that they can be closed but not shown; `nerv update` compares the numbers before it starts, names the terminals concerned and asks. The number changes only when the frames do.
- **Without launchd** (Linux, tests) the host stays a child on the pipe, as today.

## What stays

The guard, chosen per terminal when it opens; one-time tickets; the page's sign-in; `terminal.open` through the gate; nothing typed or shown on disk or in a log. A guard rule added by an update holds from the next terminal on, as is said there today for a changed port.

## Tests, failing first

- A real host with stand-in shells: the service is killed (`SIGKILL`) while a program writes numbered lines; a second service joins; every line is there once, in order. The same with a stop, and with 2 MB written meanwhile.
- A shell that exits while no service runs: its code reaches the ledger once.
- A wrong secret, an answer sent back, a late, a long and a fifth connection: refused, and the terminals go on.
- From inside the guard, both profiles: no connection to the socket, no read of the secret.
- An unknown terminal at the join is ended and written down. A host of another protocol number is left alone.
- `nerv service stop` leaves no shell, no host and no socket.
- Once with the real launchd under a scratch label and a scratch home.
