# Open in Mac terminal (F-174-T61)

Status: **accepted**, 2026-12-30 (the drawing: "buttons ok btw", F-174-T57). Nothing is built. The owner said "sudo can be useful", and "ok" to adding this button to
the Coding page. He saw the [drawing](../design/F-174-T36/README.md#the-two-buttons) before it is built, and a security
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
- **Git in the folder.** Many prompts run `git status`, and Git then starts programs the folder itself names: in its
  settings (`core.fsmonitor`, `filter.*`) and in its hooks. The review tried it: `git status` in an invented folder ran
  `.git/hooks/post-index-change`. An agent in the guard may have written them, and the Mac's Terminal would run them
  without a guard. So NERV looks first, and starts no program of the folder while looking:
  - **Settings**: a short list of harmless ones is allowed, such as `core.filemode`, `core.bare`, `core.ignorecase`,
    `user.name`, `branch.*.merge`, `remote.*.fetch`, and `remote.*.url` with an `https` or `ssh` address. Any other
    setting of the folder or the worktree, also one nobody has heard of yet, refuses. `include` and `core.hooksPath` are not
    on the list. The settings are read with `git config --list --show-scope`, with every file they include. A setting with
    which Git starts a program unasked (`core.fsmonitor`, `core.hooksPath`, `filter.*`) refuses from every scope, also from
    the owner's own settings: a worktree would run it in the folder's files. The cost: with Git LFS set up in his own Git
    settings, which is a filter, the button would refuse every folder with Git. It is not set up on this Mac today.
  - **Hooks**: NERV looks where Git itself does (`git rev-parse --git-path hooks`; the worktrees of a project share that
    folder). Any file there that does not end in `.sample` refuses. One exception: the Harness's push guard (`pre-push`). The
    hook must be byte for byte the text that the `tools/guard.mjs` of NERV's install folder writes, whether or not the
    install folder has the hook itself; if that text cannot be read there, the hook refuses. The `tools/guard.mjs` of this
    folder, which the hook runs, must be byte for byte the one of the install folder. For a push that file loads nothing else
    from the folder, only Node's own parts. Both must be plain files, no links. A folder with another version of the guard
    refuses, until it has the same one. F-174-T63 later accepts the unchanged guard of every published Harness release.
  - **Repositories inside**: `git status` also looks into a repository that this one holds (a submodule), with that one's own
    settings and hooks. A folder whose Git index holds one (mode 160000) refuses.
  - The message names the setting, the hook or the repository inside, and the owner can open his Terminal by hand.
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
| `browser.click`, which presses buttons on a page the owner allowed | It refuses NERV's own pages, under every name they have, also when they are on the allowed list |

The caller's network address proves nothing: behind Tailscale's proxy every request comes from this Mac
(`src/server.ts`). The name the page was opened with is therefore checked together with the kind of sign-in. A name can be
forged by a program, so the sign-in is the real lock.

**What is left.** Someone with the owner's open dashboard on the Mac can open an empty Terminal window. He sits at the Mac
and could do that anyway. Agents he later starts in that window have no guard; NERV cannot prevent that. The check looks once, when
the window opens. Not covered: settings, hooks and a `tools/guard.mjs` that an agent changes while the window is open; another
worktree or folder the owner goes to in it, with its own `tools/guard.mjs`; the owner's own shell and Git settings files
(`~/.zshrc`, `~/.gitconfig` and the like), apart from the Git settings named above; and other files his shell reads in a
folder (`.envrc` and the like).

**Ledger.** Opened, with folder and time. Nothing after that.

## Tests

A paired phone, the Tailscale name, the admin token and a foreign `Origin` are refused; an unknown or ended terminal, a
folder that has gone, a link that points elsewhere and a file are refused; a folder with spaces, quotes, a line break, a
leading dash or a name ending in `.command` opens as one folder or is refused, and nothing in it runs; a folder with a Git
setting that is not on the list, an unknown one too, or with a hook (`post-index-change`, a changed copy of the push
guard, the right hook with a changed `tools/guard.mjs`, and a hook in the folder a worktree shares) is refused, and so is a folder with a repository inside that has such a setting or hook, and an invented program there has not run; `browser.click` refuses this page; no tool list, job or MCP server names it; the environment holds nothing of NERV's.

## Other ways

- **`sudo` through a small helper with raised rights, or a list of allowed commands**: a door for root in a service that
  agents share. Rejected.
- **Passing the command that was refused**: then a program in the terminal could choose what the owner runs. Rejected.
