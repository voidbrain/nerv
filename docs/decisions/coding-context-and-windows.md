# Coding page: selected code as context, agents that talk, more screens, Open and drop (F-174-T37)

Status: **approved** (2026-12-23). The owner approved the idea of the first three on
2026-12-23 ("ok all three, show me the pictures") and then every picture ("seven Coding pictures ok"): the selection, the
selection in a comparison, talking agents, the second screen, Open, the drop, and the active window (F-174-T03).
The five questions are answered, at the end. Built so far: F-174-T44 to T46, "Send to…" of
section 1 and the first part of section 2. It adds to
[web terminals](web-terminals.md) and [coding remote hosts](coding-remote-hosts.md), whose rules stay.

## 1. Selected code as context (F-174-T38 to T40)

Selecting sends nothing. A small bar beside the selected lines, in the editor, the Changes tab and the compare window:

- **Send to…** pastes file, lines, version and text at the prompt of an agent window. The owner adds a question and
  presses Enter. In a comparison the text says which side it is and what it is compared with.
- **Ask Misato** quotes the lines in the one Misato conversation (F-250-T01), above an empty message.

Secrets are hidden first. The bar says where the lines go: a model on this Mac, or a cloud.

### "Send to…" as built (F-174-T38, F-174-T39)

- `POST /api/terminals/:id/selection`, for a signed-in page only, writes the ledger entry (file, lines, window; never
  the text) and then pastes. `src/terminal-selection.ts` makes the text and `src/code-selected.ts` names the version.
- It never sends Enter. A program that did not ask for paste marks, and a selection over 400 lines or 32 KB, get the
  file and the lines without the text.
- An agent that has not started, or shows a sign of a question (a notification, a title or a bare bell), cannot be
  chosen, and the base refuses it too. An agent that asks without any sign is not recognised: the text may then stand in
  its question, unsent.
- A file's version is its folder: the Files window does not know the branch, which the picture shows.
- Hiding finds known kinds of secrets only, and the bar says so.

## 2. Agents that talk (F-174-T41 to T43)

herdr's `agent` command can list, read, prompt and wait for any agent in any pane. NERV takes over less: two windows
the owner has connected can ask and answer each other, and read each other's screen. No connection, no contact.

| | Rule |
|---|---|
| Who connects | The signed-in owner, for two agent windows on the same base. An agent may ask for it; the owner presses Connect |
| What one sees of the other | Its name, folder and state, what it answers, and its screen: what that window shows or keeps (the last 256 KB), read-only, only while the connection lasts, no other window (answer 2). The page says so before Connect is pressed |
| How a question arrives | At the other agent's prompt, sent by NERV, only when that agent waits and its prompt is empty |
| What the owner sees | Question and answer in both windows, because both are ordinary input and output there; plus the connection, its count and End |
| Whose word it is | Every message starts with "another agent, not the owner". It is information: it approves nothing |
| Permission questions | No message reaches an agent that shows one, so no agent can answer for the owner. An unknown state counts as one |
| Work it starts | The asked agent works within its own window's permissions and asks the owner as always |
| No endless loop | 10 messages, then it stops until the owner allows 10 more; one open question in each direction |

**The channel.** Terminals cannot read `~/.nerv` or use the `nerv` command (F-174-T29), and that stays. The terminal
host opens one Unix socket per agent window in a private temporary folder (mode 0600) and puts its path, a secret for
that window and a small helper on the window's environment. The helper knows `list`, `ask`, `answer`, `wait` and
`screen`; the socket takes nothing else, and secret and socket end with the window. Writing an answer is an explicit `answer`: NERV
does not guess it from the screen.

**What this does not protect from.** Programs of the same user can often read each other's environment, so the secret
stops mistakes, not a hostile program already running as the owner. Such a program would gain only the connected
window and its screen, within the limit, in view of the owner. A question can also carry text that one agent read somewhere: the label
and the permission rules reduce that risk, they do not remove it.

**Reading a screen.** What is read goes through NERV's redaction of known secrets first, and reaches the other agent
marked as data, not as instructions. The redaction finds known patterns only: a secret in another form, or a private
text on the screen, passes to the other agent and to the model it uses. The ledger keeps that a screen was read and
when, never the text.

**To measure while building.** Whether Codex's own sandbox lets the helper reach the socket (F-174-T41), and how surely
NERV knows that an agent waits on a permission question (F-174-T05 gives the state). If it cannot know for an
agent, that agent cannot be asked.

### What is built first (F-174-T41, and parts of T42 and T43)

Built 2026-12-28 as the smallest part that is of use: the owner connects two agent windows, and the two exchange text.
It takes the rules above with one difference: **nothing is typed into a terminal**.

- **A message waits until it is fetched.** `ask` and `answer` leave a text with NERV, `wait` fetches it. So the owner
  tells the second agent once to listen (`"$NERV_TALK" wait`). Sending a question to its prompt stays with F-174-T42:
  it needs to know surely that no permission question is open, and the signs an agent gives today (a bell, a title) do
  not tell that from "done".
- **Not built:** `screen` and what the page says about it (F-174-T42, T43), and the try with the real programs. The
  drawn bubble over the border of the two windows is left out: it would cover the terminals. Its count and its End are
  in the line of each window.
- **`connect`** is the agent's wish. The line names no other window to the agent; the owner picks one and presses. "Not
  now" stands for 10 minutes.
- **The parts.** `src/terminal-talk.ts` in the service, not in the terminal host, whose protocol stays as it is;
  `src/nerv-talk` is the helper. A window from before this version has no channel and offers no Connect.

**Security, as built.**

| What could go wrong | What stands against it |
|---|---|
| A message answers a permission question or is taken for the owner's | No path from a message to a terminal's input. Every text starts with "another agent, not the owner", and each of its lines is quoted, so none can pass for NERV's |
| An agent reaches a window it was not connected with | One connection for each window; the socket's window decides who is asked, and a request names no window. Without a connection nothing is named, not even that others exist |
| A connection the owner did not press | Only `POST /api/terminals/:id/talk` of a signed-in page makes one; the admin token is refused. It counts once the ledger has it |
| Another program uses the socket | Folder 0700, socket 0600, a secret for each window compared in constant time; a wrong one gets no answer. Not a wall against a program of the same user (above) |
| Two agents go on for ever | Questions and answers count together: 10, then the owner's press. One question open in each direction, 8 KB each |
| A secret passes on | Known kinds are hidden before the text is kept, others are not, and the page says so |
| Something stays behind | Texts are in memory only. End, a closed window and a stop of NERV end the connection; after a restart the socket is there again, the connection is not |
| It reaches another base | The socket is a local file, and the list holds this base's own terminals only |

## 3. A window on another screen (F-174-T44 to T46)

The server part exists on F-174-T02's branch: a session takes up to 8 viewers and sends each the last 256 KB and then
the live output. Missing: today every viewer may type, and the last resize wins. So:

- One view types and sets the size, the others watch and have "Type here". Built in F-174-T44: a view that joins while no
  other is there types at once; one that joins others watches. When the typing view goes away nobody types until a view
  asks, even if only one is left, so a phone that looks never takes the size by itself. The base drops keys and sizes of
  the others.
- "Own window" opens the same session in a browser window. Its place in the page says so, with "Bring back".
- Closing the browser window brings it back. Only the window's close button ends the terminal. A reload finds it again.
- Coding's close button on the place of a terminal that is in its own window only puts the place away (B-647).
- A blocked popup changes nothing and says how to allow it.
- The layout is kept per set of screens. A browser opens no windows by itself after a reload, so that takes one press.
  The owner drags the window to the other screen; placing it there for him needs a Chrome-only permission and is left out.

### The layout per set of screens, as built (F-174-T46)

- A set is what a page may read without asking: the size of the screen it is on, and whether there are others
  (`screen.isExtended`). The sizes of the others need a permission, so they are not asked for. The desk's two screens
  are therefore two sets, one for a page on each, and two pages do not replace each other's layout. Two screens of
  one size count as one.
- `isExtended` is Chrome's, and only on https or on this Mac's own address. Elsewhere the size alone tells: the laptop's
  own screen then has one layout, with or without a second screen.
- The browser window's size is not part of it, and in Chrome neither is its zoom.
- A set without a layout starts from the last one saved on that device, also from one kept before there were sets. The
  places are shares of the page, so it fits. A device keeps 8 sets, those saved last (`src/terminal-layout.ts`).
- When the page comes to another set while it is open, its windows take the places kept there. None opens or closes.
- A terminal closed on one set leaves the others. Windows of files, Git and databases stay where they are kept.
- A window that was in its own browser window when everything closed has "Open it on the second screen" in its header.
  With one screen it has the usual button. Bringing it back, or closing its browser window, ends that. The compare
  window is no part of the layout and is not offered again.

## 4. Open… and projects without a backlog (F-174-T47 to T49)

Terminals, agents, editor, Git and compare work in any Git folder the owner opens. Where the steps assume a registered
repository today:

| Step | Assumes | Changes to |
|---|---|---|
| F-174-T02, terminal folders | home, worktrees of registered repositories | also opened projects |
| F-174-T12, agent buttons | "chosen repository or worktree" | also opened projects; Codex writes only in that folder and its Git data |
| F-174-T13, tree | registered repositories, read-only outside | opened Git folders count as repositories |
| F-174-T15, editor; F-174-T16, Git | repositories and worktrees; primary checkouts read-only | an opened project's own checkout can be edited: save and commit, also on its main branch; a push to its main branch asks first; force-push is refused (answer 4) |
| F-174-T08, Git graph; F-174-T32 and T33, compare | a registered repository | also opened projects |
| F-174-T36, preview | registered apps, no typed address | no change |
| Coding jobs, queues, landing, PR state | a registered repository | no change |

An opened folder is not trusted: NERV's own Git calls there run nothing that its settings name. A Git address is cloned
without hooks, submodules or installs. Any other web address goes to the browser.

## 5. A drop zone (F-174-T50)

| Dropped on | What happens |
|---|---|
| A folder of the tree | Copied there; an existing name asks (F-174-T67) |
| A terminal | The path is pasted, not run (F-174-T04) |
| The editor area | Opened read-only, nothing copied (answer 5) |
| The empty area or Open… | Asks: copy it to a folder, or only look at it |
| `~/.nerv-app`, a primary checkout, a saved host's folder | Refused, with the reason |

A browser gives a dropped file's content but not its path, so looking at it needs no search and no copy.

## Owner answers

1. Agents that talk: does a connection always need your press on Connect? The owner, 2026-12-23 in chat:
   "yes, always my press on Connect for now". If he tells an agent "ask Codex", it asks for the connection and he
   presses once; it then lasts until End or until a window closes. "For now": it may be looked at again later, and
   nothing is prepared for that.
2. May a connected agent also read the other's screen, as in herdr? The owner, 2026-12-23 in chat: "show
   screen yes". The recommendation was no, because a screen can show things he did not mean to pass on; section 2 says
   what limits it.
3. Is 10 messages, then your press for 10 more, a good limit? The owner, 2026-12-23 in chat: "ok".
4. In a project of yours that is not registered in NERV, may the editor save and Git commit on its main folder and
   branch? The owner, 2026-12-23 in chat: "yes, those rules are right". Pushing to its main branch asks first,
   force-push is always refused. NERV's registered projects keep branch and PR.
5. A file dropped on the editor: open it read-only, as in the picture, or upload it into that folder? The owner,
   2026-12-23 in chat: "ok" to opening it read-only; only a drop on a folder copies it there. This replaces their words
   of 2026-12-15 ("but if dragged in file viewer can upload").
