# Text suggestions in the terminal and the code editor (F-174-T20)

Status: **proposed, the owner decides** (2026-12-19). Owner in chat, 2026-12-15: "possibly, even for terminal and
coding, text suggestion?". The owner picks before any code. Nothing here is built, and no model was run for this
comparison: the speed and memory rows are expectations to measure in the first step, not measurements.

## 1. Options

| | Terminal | Editor |
|---|---|---|
| **No model (A)** | Completion of commands, flags, paths and git branches from the shell itself and its history | Completion, hover and errors from language servers (F-174-T09) |
| **Local model (B)** | A model suggests the next command from the recent lines and the folder | A model suggests the next lines from the file around the cursor |
| **Remote model (C)** | Not offered | Not offered: nothing leaves the Mac without the owner's choice, and C is the choice nobody has made |

## 2. Terminal, option A: the shell completes, NERV shows

- **How.** The terminal is a real pty running the owner's login shell ([web terminals](web-terminals.md) section 2), so
  Tab already asks the shell (zsh completion, git branch and flag completion, paths) and the history is the shell's own.
  Nothing for NERV to compute for the common case.
- **What NERV can add** without a model: a grey "ghost" suggestion from the owner's own shell history (the
  `zsh-autosuggestions` idea) shown after the cursor, accepted with Right arrow. It is drawn by the window from the
  history file the shell writes; NERV reads it on the base, never sends it elsewhere. Redacted history lines (the same
  `redactOutput` rules as the job view) are never suggested, and a line with a token pattern is skipped.
- **Cost, memory, privacy, speed.** No cost; no extra memory; nothing leaves the base; instant.
- **Risk.** A ghost line that looks like output. Mitigation: the dim style from the style guide, never pressed by
  itself; a pasted or ghost command is never run until the owner presses Enter.
- **Remote hosts** ([coding remote hosts](coding-remote-hosts.md)): the remote shell's own completion works as it is;
  NERV's ghost history is local only and is not shown inside an SSH window.

## 3. Terminal, option B: a local model suggests the next command

- **Which model.** The two local seats already installed by `init` (F-126-T04): Casper, `qwen3-coder:30b` (a coder
  model), or Misato's `inkling-2-mini:26b-a5b-nvfp4`. Casper is the fit for code and shell; Misato's seat is the
  planner, which a suggestion must never queue behind.
- **Cost.** No money; electricity and time.
- **Memory.** A 30B model resident beside Misato's 26B is the load that matters on one Mac: both loaded at once may not
  fit with the owner's other work. The first step measures it (resident size, and what swaps) before anything ships.
  If Ollama unloads one to load the other, a suggestion costs a model swap of seconds and slows Misato's next turn.
- **Speed.** A suggestion must come in well under a second to be useful while typing; a 30B model usually cannot do that
  on a long context. Realistic use: suggest only after a pause (about 800 ms) and when the shell has been idle,
  asked on a short context (last 20 lines and the folder name), cancelled on the next keystroke. To be measured.
- **Privacy.** The suggestion prompt holds recent terminal lines, which may hold a secret the live terminal never
  redacts ([web terminals](web-terminals.md) section 3). So: lines go through `redactOutput` before the prompt; the
  model is local only; nothing is stored; an alternate-screen program (vim, an agent's TUI) and any line typed after a
  password prompt (echo off) are never sent; and the owner can turn it off per window.
- **Quality.** A model sees no completion data of the shell and can invent flags. A suggestion is shown as a ghost line,
  never run, and not trusted: option A's candidates are offered first.
- **Value.** Low for common commands (A covers them); some for long pipelines and git incantations.

## 4. Editor, option A: language servers

- **How.** Completion, hover, go to definition and diagnostics (the red squiggles) come from a language server per
  language over stdio (F-174-T09's design decides which servers, how they start and the sandbox: a server runs on the
  base as a child of the terminal host, not in the service). TypeScript first (`typescript-language-server`), as the
  repository is mostly TypeScript.
- **Cost, memory, privacy, speed.** No money; roughly 100 to 400 MB per running TypeScript server for a large project
  (to measure); nothing leaves the base; tens of milliseconds, and the suggestions are exact: they come from the
  project's own types, so they do not invent a function that does not exist.

## 5. Editor, option B: a local model suggests the next lines

- **Which model.** Casper's `qwen3-coder:30b` is the natural fit (the Qwen coder family supports fill-in-the-middle
  prompts, the shape an editor needs). Whether the installed build honours that format is checked in the first step.
- **Cost / memory / speed.** As section 3: no money; memory shared with Misato; a multi-line suggestion needs seconds
  on a 30B model, so it only works as an on-demand "suggest" (a key, or after a pause) shown as a ghost block accepted
  with Tab, not as as-you-type completion. A smaller coder model would be faster; that is a new model for the owner to
  choose and install, and not assumed here.
- **Privacy.** The file around the cursor is the prompt: local only, never an allowlist-external file, never a file in
  the deny list ([coding jobs](coding-jobs.md): `.env`, keys), nothing stored or logged; a file with a secret pattern is
  not sent. The ledger records that a suggestion was asked (`suggest.ask`, window, model, time) and never the text.
- **Quality.** Suggestions may be wrong and compile fine. They are never applied without Tab, and a diagnostic from the
  language server (A) always wins over a model's line.

## 6. Comparison and recommendation

| | Money | Memory | Speed | Leaves the Mac | Accuracy |
|---|---|---|---|---|---|
| Terminal A (shell + history) | 0 | none | instant | no | exact for what exists |
| Terminal B (local model) | 0 | 30B beside Misato; measure | seconds; pause-triggered | no (redacted, local) | may invent flags |
| Editor A (language servers) | 0 | 100–400 MB per server | tens of ms | no | exact (types) |
| Editor B (local model) | 0 | as terminal B | seconds; on demand | no | plausible, unchecked |

**Recommendation.** Build A in both places first: the terminal needs nothing beyond the shell (plus the optional history
ghost line), the editor needs the language servers of F-174-T09. Defer both B options until a first measurement step has
run Casper for a day on the owner's Mac and reported memory pressure with Misato resident, latency to first token, and
how often a suggestion was accepted. If B goes ahead, only on demand in the editor and by pause in the terminal, off by
default, with the redaction and ledger rules above. No remote model in either place.

## 7. Steps after approval

Estimates at agent speed, not measurements: (1) the history ghost line in the terminal window, 2 h, after F-174-T02;
(2) editor completion and errors: F-174-T09's servers wired to the editor, as that design plans; (3) a measurement run
of Casper for suggestions, memory beside Misato and latency, 1.5 h agent plus a model run that needs the owner's
machine, so a live-base step; (4) option B in the editor or terminal only if the owner wants it after (3), 3 h each. The
suggestion overlay (ghost text, accept key) is a Bricks need on `bx-terminal` and the editor, recorded in bricks when the
design is approved.

## Open questions for the owner

1. Build option A in both places first (recommended), and wait with a model until it has been measured?
2. The terminal's ghost suggestion from your shell history: yes (recommended), or only the shell's own Tab?
3. Is the measurement run of Casper beside Misato on your Mac, to decide option B, wanted at all?
4. If B comes later: only on demand in the editor and by pause in the terminal, off by default (recommended), or on?
