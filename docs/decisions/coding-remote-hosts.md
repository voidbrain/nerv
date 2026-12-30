# Terminals and file browsing on other machines: SSH and SFTP (F-174-T14)

Status: **approved by the owner** (2026-12-19, answers at the end). Owner in chat, 2026-12-15: "in code page, i will run terminal inside
windows. i think i will have a button to open new window. will be able to explore my mac folders? open a project? see
folders and files tree? open in ssh? ftp? a shortcut button to open claude (code, api or both?), qwen, agy, codex.."
Nothing here is built. It extends [web terminals](web-terminals.md), which stays local only; this is the one
exception, and it is the owner's own SSH, not the Kaji line.

## 1. What the owner asked, and the answers

| Ask | Answer |
|---|---|
| Explore my Mac folders, open a project, see the folder and file tree | The base's own tree: F-174-T07 (tree and viewer) over the allowlisted repositories, extended by "Open folder" for any folder under the owner's home that the owner picks once and NERV saves as a place. Never above `$HOME`; never `~/.ssh`, `~/.gnupg`, `~/.aws`, `~/.config/gh`, `~/.nerv-app`, `~/.nerv-lifecycle` (the coding jobs' deny list, [coding jobs](coding-jobs.md)) |
| Open in SSH | A saved host (section 2) opens a terminal window whose shell is `ssh <host>` (section 3) and a tree over SFTP (section 4) |
| FTP | **Refused.** Plain FTP sends the password and the files in clear. SFTP (inside SSH) does the same job; FTPS is not offered either, to keep one transport and one set of keys |
| A shortcut button for claude, qwen, agy, codex | Section 5 |

## 2. Saved hosts

- **Where they come from.** NERV reads the owner's own `~/.ssh/config` (the `Host` blocks, `HostName`, `User`, `Port`,
  `IdentityFile`, `ProxyJump`) and offers each non-wildcard `Host` as a candidate. The owner picks which to save, with a
  label (for example `NERV-02`). The saved list is `{label, alias}` only: the alias is the `Host` name in `~/.ssh/config`.
- **Keys and passwords are never NERV's.** NERV stores no key, no passphrase and no password, and does not copy
  `IdentityFile` contents. Authentication is `ssh` itself: the owner's keys, `ssh-agent` and the macOS Keychain
  (`UseKeychain`, `AddKeysToAgent`). A host that needs a passphrase the agent does not hold fails with "unlock the key in
  your agent" and a copy-paste `ssh-add` line; NERV never asks for the passphrase in a form.
- **Host keys.** `StrictHostKeyChecking` stays as the owner's config has it; NERV adds nothing and never passes
  `-o StrictHostKeyChecking=no`. An unknown host key stops the connection with the fingerprint shown, and the owner
  trusts it once in their own terminal (`ssh <alias>`), then reconnects. NERV does not write `known_hosts`.
  Built (F-174-T25, 2026-12-27) in the strictest reading: under `BatchMode` `ssh` refuses such a key without naming it, so
  NERV looks once more with `ssh -v`, behind the same guard, with every way to sign in off, and reads only the key's type
  and fingerprint. No button accepts a key. A key that changed or was revoked is told as a warning, with no command to
  trust it. When a jump host's own key is the unknown one, no fingerprint is shown.
- **Stored in** NERV's SQLite, per base, like the saved terminal layouts ([web terminals](web-terminals.md), section 4).
  Nothing of it goes to Git, the Kaji line, other bases or the ledger beyond the label.
- **Limits.** At most 8 saved hosts and the existing 8 terminals per base, remote ones included.

## 3. A terminal over SSH

- It is a terminal window like the local one ([web terminals](web-terminals.md), sections 2 to 4): the terminal host runs
  `ssh -tt <alias>` in its pty (`BatchMode=yes`, `ConnectTimeout=10`, so it never waits on a prompt NERV cannot show;
  `ServerAliveInterval=30` so a dead link ends the window). The window header shows the host label, a lock mark and the
  state (connecting, open, ended).
  Connecting ends when something other than a warning of `ssh` itself has stood for 0.3 s; a server's greeting before the
  sign-in counts too, so a sign-in refused after one shows open for a moment.
- **Same gate.** `terminal.open` through `Ledger.propose` and `Ledger.authorize`, with the host label as the target; the
  signed-in click is the approval (the owner's answer 2 in the web terminals design). The ledger
  keeps the label, the device, start, end, exit code and byte counts; never the command line or what was typed.
- **Redaction** is the same as local: the live window is not redacted, everything shown elsewhere is.
- **The environment** is the allowlist of the local terminals plus `SSH_AUTH_SOCK` for this process only; NERV's secrets
  are never passed. NERV does not forward the agent (`ForwardAgent no` is passed explicitly): a remote machine does not
  get the owner's keys because of a click here.
- **Reconnect.** A dropped link ends the window and offers Reopen; nothing reconnects by itself. Sessions that must
  survive (a long agent run) are the owner's `tmux` or `screen` on the remote host: NERV can open `ssh <alias> -t tmux
  new -A -s nerv` as an option, and does not install anything remotely.

## 4. The folder tree over SFTP

- **Transport.** SFTP over the same `ssh` (`ssh -s <alias> sftp`) run by the terminal host, speaking the SFTP protocol
  on its stdio, so the owner's config, agent and `ProxyJump` apply with one authentication path. No SSH library with its
  own key handling is added. Whether the client is the system `sftp -b -` in batch mode (recommended, no new package) or
  a small npm package (through the owner's npm gate) is question 5.
- **Read-only first.** The tree lists folders, shows file sizes and dates and opens a file in the viewer (F-174-T07),
  capped at 2 MB per file and with a binary check. The first folder is the remote home. Editing and upload follow the
  local order (F-174-T15, F-174-T13) and ask before every remote write, whatever the local setting.
- **No sync.** NERV keeps no copy of a remote tree and no cache on disk; a viewed file is held in memory for the window.
- **Paths.** A path is shown and passed as the remote sees it; the tree never follows a link out of the opened folder
  without saying so. Dropping a remote file on a terminal pastes its remote path (quoted), never a local one.
  Not built yet in the page: it waits for a part of Bricks (F-174-T85).
- **As built** (F-174-T26, 2026-12-27: `src/remote-files.ts`): each saved host is a place of the Files window, under "Other
  computers", and starts in its home folder; nothing above it opens. One `sftp` for each look, behind the terminals'
  guard, ended with it after 20 seconds at most. The strictest reading of links: one is shown as a link and never opens. In a folder where a name
  is not plain, over two lines for example, or is listed twice, no file opens: the listing could not be trusted.
  What is closed by name on this Mac (hidden names, keys, sign-ins) is closed there. `sftp` writes a file only where it can
  seek, so not into a pipe (tried with OpenSSH 10.5): a viewed file goes through a file of the temporary folder that has
  lost its name before the first byte comes, so no other program finds it, and that is gone when the look ends.
- **A project on another machine** is a saved host plus a folder. Coding jobs and agents still run only on an
  allowlisted local repository ([coding jobs](coding-jobs.md)); remote jobs are out of scope here and are the Kaji
  line's business ([runtime boundaries](runtime-boundaries.md)).

## 5. The shortcut buttons for agents

A toolbar button per agent opens a terminal window and types the agent's command line into it, without pressing Enter
for a command the owner has not used before (the owner presses Enter; after the first run the button may run it).

| Button | Command | Notes |
|---|---|---|
| Claude Code | `claude` | The owner's CLI login, in the window's folder |
| Claude API | not a terminal program | The API is a model call, not a shell program; it is the F-213 SDK runner and runs as a coding job with a cost card, not a terminal. Offered as "both" only if the owner wants a button that starts that job; recommended: no button here |
| Qwen | `qwen` | As installed on the host |
| agy | `agy` | As installed on the host |
| Codex | `codex` | As installed on the host |

A button is shown only where `command -v <agent>` finds the program (checked on the host the window runs on, local or
SSH). The list lives in one table in `src/`, so a new agent is one row. NERV does not install or log in to an agent.

## 6. Risks and what stops them

| Risk | Stop |
|---|---|
| NERV becomes a key store | It stores aliases only; `ssh` and the agent hold keys (section 2) |
| A remote host trusts NERV by accident | No agent forwarding, no `known_hosts` writes, no `StrictHostKeyChecking=no` |
| A bad ticket opens a remote shell | Same single-use, 30 s, origin-checked socket ticket and `terminal.open` gate as local |
| Passwords in clear | FTP refused; password logins are not offered (`BatchMode=yes`); only keys through `ssh` |
| A remote file leaks into logs | No remote content in the ledger, logs or disk; the last line on a window header is redacted |
| A hung link keeps a window | Timeouts and keep-alives above; the window ends and says so |

## 7. Steps after approval

Estimates at agent speed, not measurements: (1) saved hosts: read `~/.ssh/config`, the list and its settings page, 2 h;
(2) a terminal over SSH in the terminal host, 2 h, after F-174-T02; (3) the SFTP tree, read-only, 3 h, after F-174-T07;
(4) the agent shortcut buttons, 1.5 h; (5) the owner's check on NERV-02 (a terminal, a folder tree, a dropped path),
0.25 h owner. Recorded 2026-12-22 as F-174-T24 (1), F-174-T25 (2), F-174-T26 (3, on F-174-T13's tree) and F-174-T27 (5);
(4) is F-174-T12. The Bricks needs (host picker, tree rows with a lock mark) are recorded in bricks when the design is
approved.

## Open questions for the owner

1. Approve this design: SSH and SFTP only, aliases from `~/.ssh/config`, nothing of keys stored, no FTP and no FTPS?
2. Local folders beyond the repositories: "Open folder" for any folder under your home that you pick (recommended), or
   only the allowlisted repositories?
3. The "Claude API" button: no button (recommended; the API is the F-213 runner, a coding job), or a button that
   starts that job?
4. Agent buttons: type the command and wait for Enter the first time (recommended), or always run at once?
5. SFTP client: the system `sftp` in batch mode (no new package, recommended) or a small npm package (the npm gate)?

## Question for the owner: NERV's installed folder

Moved here on 2026-12-27 from F-174-T13; the answer is the step F-174-T83. As it was asked on 2026-12-24:

> Open question to the owner, 2026-12-24: this step said ~/.nerv-app is shown read-only, docs/decisions/coding-remote-hosts.md that the denied folders never are. Until the answer it is not shown. Proposal: its own read-only place, never reached through "Open folder"

May the Files window also show NERV's installed folder (`~/.nerv-app`)?

- Yes, as proposed: its own read-only place, never reached through "Open folder".
- No: it stays not shown, as now.

**Answered** 2026-12-30 in chat: yes, as proposed. "groups 1 and 2 ok". Then, asked once more by name because the page had not said that it loosens a protection: "ok", the same day. F-174-T83 builds it, and it is switched on after its security review.

## Owner answers

2026-12-19 in chat: "ok" to all. The design is approved and every recommended answer is taken.
