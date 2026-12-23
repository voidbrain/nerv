# Coding page: selected code as context, agents that talk, more screens, Open and drop (F-174-T37)

Status: **proposed, the owner decides** (2026-12-23). The owner approved the idea of the first three on 2026-12-23
("ok all three, show me the pictures"); building waits for the yes to the pictures. Nothing here is built. It adds to
[web terminals](web-terminals.md) and [coding remote hosts](coding-remote-hosts.md), whose rules stay.

## 1. Selected code as context (F-174-T38 to T40)

Selecting sends nothing. A small bar beside the selected lines, in the editor, the Changes tab and the compare window:

- **Send to…** pastes file, lines, version and text at the prompt of an agent window. The owner adds a question and
  presses Enter. In a comparison the text says which side it is and what it is compared with.
- **Ask Misato** quotes the lines in the one Misato conversation (F-250-T01), above an empty message.

Secrets are hidden first. The bar says where the lines go: a model on this Mac, or a cloud.

## 2. Agents that talk (F-174-T41 to T43)

herdr's `agent` command can list, read, prompt and wait for any agent in any pane. NERV takes over less: two windows
the owner has connected can ask and answer each other. No connection, no contact.

| | Rule |
|---|---|
| Who connects | The signed-in owner, for two agent windows on the same base. An agent may ask for it; the owner presses Connect |
| What one sees of the other | Its name, folder and state, and what it answers. Not its screen (question 2) |
| How a question arrives | At the other agent's prompt, sent by NERV, only when that agent waits and its prompt is empty |
| What the owner sees | Question and answer in both windows, because both are ordinary input and output there; plus the connection, its count and End |
| Whose word it is | Every message starts with "another agent, not the owner". It is information: it approves nothing |
| Permission questions | No message reaches an agent that shows one, so no agent can answer for the owner. An unknown state counts as one |
| Work it starts | The asked agent works within its own window's permissions and asks the owner as always |
| No endless loop | 10 messages, then it stops until the owner allows 10 more; one open question in each direction |

**The channel.** Terminals cannot read `~/.nerv` or use the `nerv` command (F-174-T29), and that stays. The terminal
host opens one Unix socket per agent window in a private temporary folder (mode 0600) and puts its path, a secret for
that window and a small helper on the window's environment. The helper knows `list`, `ask`, `answer` and `wait`; the
socket takes nothing else, and secret and socket end with the window. Writing an answer is an explicit `answer`: NERV
does not guess it from the screen.

**What this does not protect from.** Programs of the same user can often read each other's environment, so the secret
stops mistakes, not a hostile program already running as the owner. Such a program would gain only the connected
window, within the limit, in view of the owner. A question can also carry text that one agent read somewhere: the label
and the permission rules reduce that risk, they do not remove it.

**To measure while building.** Whether Codex's own sandbox lets the helper reach the socket (F-174-T41), and how surely
NERV knows that an agent waits on a permission question (F-174-T05 gives the state). If it cannot know for an
agent, that agent cannot be asked.

## 3. A window on another screen (F-174-T44 to T46)

The server part exists on F-174-T02's branch: a session takes up to 8 viewers and sends each the last 256 KB and then
the live output. Missing: today every viewer may type, and the last resize wins. So:

- One view types and sets the size, the others watch and have "Type here".
- "Own window" opens the same session in a browser window. Its place in the page says so, with "Bring back".
- Closing the browser window brings it back. Only the window's close button ends the terminal. A reload finds it again.
- A blocked popup changes nothing and says how to allow it.
- The layout is kept per set of screens. A browser opens no windows by itself after a reload, so that takes one press.
  The owner drags the window to the other screen; placing it there for him needs a Chrome-only permission and is left out.

## 4. Open… and projects without a backlog (F-174-T47 to T49)

Terminals, agents, editor, Git and compare work in any Git folder the owner opens. Where the steps assume a registered
repository today:

| Step | Assumes | Changes to |
|---|---|---|
| F-174-T02, terminal folders | home, worktrees of registered repositories | also opened projects |
| F-174-T12, agent buttons | "chosen repository or worktree" | also opened projects; Codex writes only in that folder and its Git data |
| F-174-T13, tree | registered repositories, read-only outside | opened Git folders count as repositories |
| F-174-T15, editor; F-174-T16, Git | repositories and worktrees; primary checkouts read-only | an opened project's own checkout can be edited (question 4) |
| F-174-T08, Git graph; F-174-T32 and T33, compare | a registered repository | also opened projects |
| F-174-T36, preview | registered apps, no typed address | no change |
| Coding jobs, queues, landing, PR state | a registered repository | no change |

An opened folder is not trusted: NERV's own Git calls there run nothing that its settings name. A Git address is cloned
without hooks, submodules or installs. Any other web address goes to the browser.

## 5. A drop zone (F-174-T50)

| Dropped on | What happens |
|---|---|
| A folder of the tree | Copied there; an existing name asks (F-174-T13) |
| A terminal | The path is pasted, not run (F-174-T04) |
| The editor area | Opened read-only, nothing copied (question 5) |
| The empty area or Open… | Asks: copy it to a folder, or only look at it |
| `~/.nerv-app`, a primary checkout, a saved host's folder | Refused, with the reason |

A browser gives a dropped file's content but not its path, so looking at it needs no search and no copy.

## Open questions for the owner

1. Agents that talk: does a connection always need your press on Connect? Recommended: yes. If you tell an agent "ask
   Codex", it asks for the connection and you press once; it then lasts until End or until a window closes.
2. May a connected agent also read the other's screen, as in herdr? Recommended: no, only questions and answers. A
   screen can show things you did not mean to pass on.
3. Is 10 messages, then your press for 10 more, a good limit? Recommended: yes.
4. In a project of yours that is not registered in NERV, may the editor save and Git commit on its main folder and
   branch? Recommended: yes, it is your folder; pushing to its main branch asks first, force-push stays refused.
5. A file dropped on the editor: open it read-only (recommended, as in the picture), or upload it into that folder, as
   you said on 2026-12-15 ("if dragged in file viewer can upload")? Copying would then be the drop on a folder.
