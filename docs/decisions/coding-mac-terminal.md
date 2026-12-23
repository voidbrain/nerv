# Open in Mac terminal (F-174-T61)

Status: **proposed**, 2026-12-23. Nothing is built. The owner said "sudo can be useful", and "ok" to adding this button to
the Coding page. He sees the [drawing](../design/F-174-T36/README.md#the-two-buttons) before it is built, and a security
review in a fresh context comes first.

## In plain words

- Terminals in NERV refuse `sudo`, and that stays so. Whoever is root can undo the guard that protects the running NERV
  and the main checkouts.
- For such a command, press "Open in Mac terminal". The Mac's own Terminal app opens in the same folder. You type there.
- That window is not NERV's: no guard, no line in NERV about what you do there.
- Only you, on the Mac. The phone does not show the button. No agent, job or message can press it.

## How it works

- The button is in the title bar of a terminal window (F-174-T03), directly left of Close. Place agreed with the agent that
  builds the terminals; the owner's yes to the drawing is still open.
- The page sends the terminal's id, never a path. NERV looks up that terminal's **start folder**, checks that it is still a
  real folder on the list, and runs `/usr/bin/open -a Terminal <folder>` without a shell and with an almost empty
  environment. NERV does not know where the shell went after a `cd`, so the button's hint says "in the start folder".
- No command is passed, prepared or copied. A file is refused: Terminal would run one that ends in `.command`.
- In `~/.nerv-app` and the main checkouts NERV's terminals are read-only, and the Mac's Terminal is not. There the button
  asks once: "This window can change files here."
- A route of its own, outside the terminals' guard and their process.

## Who may press it

| Caller | Answer |
|---|---|
| The dashboard on the Mac, opened by its local name, with the owner's session | Yes |
| A paired phone, wherever it is | Refused: by the kind of its sign-in |
| The dashboard by its Tailscale name, also on the Mac | Refused: by the name the page was opened with |
| The admin token | Refused |
| Misato, a pilot, a job, a queue, a message, another base | There is no tool for it |
| An agent in a NERV terminal | It has no session: the guard closes NERV's data folder |
| A page in the Preview window | Its policy lets it ask only its own server |

The caller's network address proves nothing: behind Tailscale's proxy every request comes from this Mac
(`src/server.ts`). The name the page was opened with is therefore checked together with the kind of sign-in. A name can be
forged by a program, so the sign-in is the real lock.

**What is left.** Someone with the owner's open dashboard on the Mac can open an empty Terminal window. He sits at the Mac
and could do that anyway. Agents he later starts in that window have no guard; NERV cannot prevent that.

**Ledger.** Opened, with folder and time. Nothing after that.

## Tests

A paired phone, the Tailscale name, the admin token and a foreign `Origin` are refused; an unknown or ended terminal, a
folder that has gone, a link that points elsewhere and a file are refused; a folder with spaces, quotes and a leading dash
opens as one folder; no tool list, job or MCP server names it; the environment holds nothing of NERV's.

## Other ways

- **`sudo` through a small helper with raised rights, or a list of allowed commands**: a door for root in a service that
  agents share. Rejected.
- **Passing the command that was refused**: then a program in the terminal could choose what the owner runs. Rejected.
