# Git for a project on the Coding page (F-174-T16)

Status: **built, one question open** (2026-12-27, end of this page). Owner in chat, 2026-12-15: "git? fetch, push, pull,
branches..". The rules are those of agents, as the owner confirmed on 2026-12-23 for projects registered in NERV: a branch
and a PR, nothing committed or pushed on main.

One Git window beside the terminals (`web/src/git-window.ts`), for one project or worktree at a time; the base does the
work (`src/git-panel.ts`) and checks it again, whatever the page shows.

## 1. What it does, and where

| Place | Open here |
|---|---|
| A worktree beside the project's checkout | State, fetch, pull, push, commit, switch, new branch, new worktree |
| The project's own checkout | State, fetch, new worktree. It stays on its main branch as it is |
| A coding job's worktree (`job-…`) | State, fetch, new worktree |

NERV's own install is never a place, nor is a folder that is not registered in NERV (F-174-T47).

- **Fetch** asks the origin for its branches and changes only what is kept here of the origin.
- **Pull** is a fetch, then the branch moves forward. When both sides have new commits it stops and offers a terminal.
- **Push** sends the current branch to the branch of the same name, never by force. The origin refuses what is not a step
  forward.
- **Commit** takes the ticked files, whole, as they are at that moment. What else was staged stays staged. The message is one
  line: the Bricks in use has no field for more, though the base takes more. A file whose
  name says that it can hold a key is marked, and "Choose all" leaves it out.
- **Switch** goes to a local branch that no worktree has. **New branch** starts where the worktree stands and keeps the
  changes. **New worktree** starts at the origin's main branch, just fetched.
- **Closed**: commit, push, switch to and create on the main branch, both the configured one and the one the origin names,
  whatever its capitals; and, while a merge or a rebase is unfinished or files are in conflict, everything but fetch and
  new worktree.
- **Not offered**: force-push, reset, discard, stash, amend, rebase, deleting a branch or a worktree.

A refusal is one word from the base, which the page puts in English or Italian, with what git said (of an address no
more than its host) and "Open a terminal
here".

## 2. What keeps it safe

It runs git in the owner's projects for a page, also on a paired phone.

- **Who.** The sign-ins that may open a terminal, while terminals are on, asked again once the request has fully arrived.
  Never the admin token, another base or the phone apps' own listener.
- **What the page can say.** A place by its id, a file by its number in the list it saw, a branch of the list, a new name of
  plain letters, a message. No path, option, address or commit reaches git from it. When the list or the branch changed
  since, nothing is done.
- **Arguments** go to git as a list, never through a shell; file names go through its input, taken literally.
- **A project's own settings** are plain ones or the project is refused, with the setting's name: a list of what is
  harmless (`PLAIN` in `src/git-panel.ts`), not of what is not, since git knows hundreds of settings and gets new ones.
  Refused so are a filter, a hook, a helper or an `ssh` command of the project's own, a file it takes in (`include`,
  `includeIf`), an alias, a rewritten address, a proxy and options for a merge. Of 45 repositories looked at on
  2026-12-27, by the names of their settings only, none has another than the plain ones.
- **The owner's own settings** count, so a sign-in with the owner's `ssh` or helper works; but hooks, filters, fsmonitor,
  signing, checks of signatures and background upkeep are off, also those that hold for one worktree alone.
- **Addresses** are https, http, ssh, git, file, `host:path` or a folder, as they are after every rewriting; git is told
  the same. Any other kind would start a program. A folder in a worktree is refused: an agent writes there, and git runs
  that repository's own hooks.
- **Submodules.** Git would work in the other repository with that one's settings. Looking leaves them out; commit, pull,
  switch and new branch are refused where there is one, and a pull or switch that would bring one. Fetch, push and new
  worktree work.
- **Hooks.** A push runs the checkout's own `pre-push` hook, the push guard, as a coding job's push does. A project that
  names a folder of hooks (`core.hooksPath`) is refused unless it is one in its own checkout and in no worktree. A commit runs none,
  as NERV's own commits do not, and is not signed: a project whose `pre-commit` hook checks something finds it in CI.
- **Filters and partial clones.** With its filter off, Git LFS would write the wrong file, so such files cannot be ticked
  and a pull or a switch that would write one is refused. A partial clone is refused for what writes files: git asks the
  origin for a missing one by itself, with whatever program the settings name, or leaves it out and says all is well.
- **Git's folders** are named by NERV, not read from the worktree's `.git` file. No link may stand anywhere in what git
  writes there, a branch is a plain file, and none of the origin's branches may stand for one here. A branch that only stands for another is not
  offered.
- **Environment.** Only what git and `ssh` need; none of NERV's own values, also not for the hook.
- **Time.** 20 s for a question, 60 s for the origin, 120 s for a push or a change of files; then git is ended with all it
  started. One change at a time in a project.

## 3. The ledger

Each change is an owner action, `git.commit`, `git.push` and so on: the click is the approval, as for a terminal, and a
`deny` in the owner's rules refuses it before git starts. Kept: the project, the device, the commit, a new or chosen
branch, how many files, and the refusal's word. Never a file's name, the message or git's words.

## 4. Not here

The graph and the diff beside it (F-174-T08), and projects that are not registered (F-174-T47).

## Open question for the owner

May the Git window pull `main` in a project's own checkout (fast-forward only)? Until the owner answers it refuses.
