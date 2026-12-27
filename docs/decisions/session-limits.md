# A coding session at its subscription's limits (F-272)

Status: the thresholds and the order of the choices are **decided** by the owner (chat, 2026-12-23 and 24). The **first step** of
the restart is **decided and ready to build** (by the coordinator, after two reviews, 2026-12-24). The later step is **not designed yet**. Built so far: the reading, `nerv session-limit read` (F-272-T02).

| | Steps | Hours |
|---|---|---|
| First step | F-272-T01 to T06, T08, T11 | 14 |
| Later, not designed yet | F-272-T07, T09, T10, after the owner's yes (T12) | about 9, and 0.25 of the owner's |

T02 is built on F-268-T07's hold; the other steps of the first part are still to build.

This page is the level Normal of [the four levels](usage-levels.md). It holds for the coordinator session and its agents
together: they use the same subscription.

## What happens

| | 80% | 90% |
|---|---|---|
| Five hours | No new agent starts; the running ones finish | Finish the step, save, write the note, pause; go on once after the reset |
| Week | The owner is told once, with the reset day | Finish the step, save, write the note; one card asks him |

The card's choices, in the owner's order: 1 wait for the reset; 2 hand over to another subscription; 3 paid API use inside
the daily 5 dollars; 4 go on with the last 10%. Never a silent switch (F-221-T02).
**No answer starts nothing,** also after the week has renewed: everything on that subscription stays paused and the question
stays open. It goes on after the weekly reset only if the owner chose 1. One exception: until the card is built (F-272-T06)
there is no question, so the queues' weekly hold (F-272-T11) ends when the week renews. In the first step the card shows 2 and 3 as not
available yet for a session; a queue's agent the owner changes as today.

Queues and keeper jobs hold at both 90% lines too and follow the same card. This was a line of the coordinator's proposal of
2026-12-24, to which the owner said "yes, add the four levels and the balancing to the backlog". F-272-T11 builds the weekly
hold. On a reading that is old or missing, the session goes on and says so once.

## How a paused session starts again

**First step (F-272-T04): the session wakes itself in its own window, and NERV starts nothing.** If the window does
not go on, NERV sends one message. So NERV never puts a second session on a branch.

1. Pausing: every agent has saved, committed and stopped; the session records the pause and its note, then sets one wake-up
   in its own window, three minutes after the reset, with the agent program's one-time schedule. Then it does nothing. For
   the week it sets the wake-up only once the owner has chosen to wait, and the pause cannot be taken before his answer.
2. Waking, or when the owner writes in the window: it first reads the limits. Still over: the pause stays, and it moves to
   the new reset with a new wake-up. If the **week** is at its stop by then, the pause becomes a weekly one: no wake-up, and it
   waits for the card. Under: it **takes** the pause in NERV, which works once, and goes on with its whole
   conversation. If NERV does not answer, it does not go on, and says so. If the owner wrote first and the wake-up comes
   later, it sees that its own session took the pause, and does nothing more.
3. NERV counts 15 minutes after the reset in which the Mac was awake (it looks every minute; after a gap the count starts
   again). If nobody took the pause, one message: which session, where, and that it is closed, busy or waiting. It says to
   close the old window before opening a new session from the note.
4. The coordinator starts its agents again from the note. Nothing else starts them.

The price: with the window closed or the Mac restarted, work stands still until the owner opens it.

**A risk that exists today and stays:** a session resumed in a second place, while its first window is open, gives two writers
on one branch. This step neither causes nor removes it.

### Later, not designed yet: NERV starts a new session

The hand-over to another subscription (F-272-T07) needs it. It starts only if the message above proves to come often **and** the
owner says yes (F-272-T12), and then with its own design and its own security review. The idea so far is two guards: a hook that
blocks the old session once its pause is gone (T09), and NERV that looks, takes the pause and looks again (T10).

Open points from the review, not solved:

- A copy of the session with a new ID (`--fork-session`, `/branch`) and two windows on one ID both pass the hook.
- A command that already runs in the background can still commit.
- The hook must not hold up sessions without a mark, and must work without NERV's own files.
- Its block message must name one command that removes the mark without NERV. Cancelling the pause removes the mark too.
- Without the hook the hand-over (T07) can never be used.
- Which folder and branches count: the note lists every worktree, but a main checkout or an untrusted folder needs an answer.

### The ways compared

| | Resume without a window (today, F-090-T04) | New session from the note | The session's own wake-up |
|---|---|---|---|
| What the owner sees | Nothing while it runs; then the last answer in NERV's inbox | A new session in the program's list, which he can open and answer | The same window goes on; he can type at any time |
| What is lost | Work past the time limit; a permission question has nobody to answer it | The conversation; only what the note says is kept | Nothing |
| Its cost | Reads the whole old conversation again | Reads the note: the least | Reads the whole old conversation again |
| Old window still open | **Two writers on one branch** | **Two writers**, even with both guards for copies and background commands | It is that window |
| Window closed, or Mac restarted | Works | Works | Does not start |
| Mac asleep at the reset | Starts after waking: NERV looks every minute (not tested) | The same (not tested) | Started after waking in the test |

### The tests

2026-12-24, no real agent and no running service. **First**, in temporary folders, NERV's real resume code and database with a
small **stand-in** for the agent, which writes a file and commits it, three times:

| Case | Result |
|---|---|
| Resume, normal | Three pieces committed. No notice while it ran, one at the end |
| Resume, longer than the time limit (0.7 s in the test, 5 minutes in NERV) | Stopped after one piece, the second left uncommitted. The notice says it "was not resumed" and nothing starts it again |
| Resume while the window is open and goes on too | Both wrote the same conversation and committed to the same branch; the window's session failed in the middle of its second piece. The notice said all was well |
| Resume with uncommitted work in the folder | Ran, and did not mention it |
| Own wake-up | The window finished its three pieces |
| Own wake-up, window closed | Nothing started |
| Own wake-up, stopped over the reset, as in a sleep | Started when it went on again |

**Second**, a small model of the later step that tries every order of its events: a turn in the old window, an old agent that
still works, NERV's start. "Two writers" means the old side can still write after the new session started:

| | Old window used | Old agent still working | Both |
|---|---|---|---|
| Taken once only | Two writers | Two writers | Two writers |
| With the hook only | None | Two writers | Two writers |
| With the two looks only | Two writers | None | Two writers |
| With both | None* | None* | None* |

*Only for what the model has: one old window and one old agent. It covers neither copies of the session nor commands that run in
the background, so this "None" is not a proof of safety.

It shows that "taken once" is not enough, which is why NERV starts nothing in the first step.

### What Claude Code does by itself

Read on 2026-12-24 in the documentation at code.claude.com/docs/en; version 2.1.357 is installed. None of it was tried here.

| Claim | Page |
|---|---|
| Stopped at 100%, an open window waits and goes on after the reset (since 2.1.234, on by default). **Not** in background sessions and `-p` runs; not by itself in Remote Control and team sessions, or for a reset more than 24 hours away, so usually not for the week; it stops after three continuations; after a sleep of more than about 30 minutes over the reset it needs Enter | interactive-mode, "Wait for a usage limit to reset" |
| A one-time schedule runs only while the session is open and idle; if it is busy, after the current turn. Resuming a session drops one whose time has passed | scheduled-tasks, "Limitations" |
| One conversation resumed in two places at once can lose messages | sessions |
| A hook before a prompt also runs for a scheduled prompt and an agent's report, and can block Claude Code's own continuation; a hook before a tool call also runs in its agents. A hook that fails lets the action through unless `onFailure` is `block` (since 2.1.295) | hooks; interactive-mode, "Cancel the wait" |
| `claude agents --json` lists running sessions as busy, waiting or idle. It does not say if an idle open window still has an agent at work | agent-view, "List sessions as JSON" |
| `--bg` from a script refuses a folder that is not trusted; in a main checkout the session moves to its own worktree before it edits, in a linked worktree it stays | agent-view, "How file edits are isolated" |
| The desktop app starts one catch-up run for runs missed in a sleep | desktop-scheduled-tasks, "Missed runs" |

So the wait at 100% is a help in an open window for the five hours, not something to rely on. The wake-up is set at 90%, before
it. A session that ran to 100% without a pause has no note and NERV starts nothing for it. A background session never waits by
itself: it needs its own pause and wake-up like any other.

### What the build must do

- **F-272-T03, T04:** the pause is taken in one transaction, once, also after a restart of NERV. A pause is
  refused while an agent in the note has not stopped, or work is uncommitted.
- **F-272-T11, before the card (F-272-T06):** the weekly hold for queues and keeper jobs, with the hold that F-268-T07 uses for
  the five hours.
- **F-272-T04:** when the resume of F-090-T04 hits its time limit, its notice must say that work was cut off, not that
  nothing ran.
- **F-272-T04, T06:** a pause for the week can be taken only after the owner's answer, so T06 needs T04.

## Questions for the owner

None for the first step. Whether NERV may ever start a new session by itself is asked later (F-272-T12), if the message comes often.

## Not here

How a session behaves is the same in every project, so asking for the reading, pausing and the wake-up are a proposal for
project-harness (F-272's notes). A program without a one-time schedule gets only the message.

## Rejected

- **Resume without a window:** two writers when the window is still open, a time limit that cuts work, and nothing for the
  owner to see. It stays for sessions recorded by hand.
- **NERV starts a new session after 15 minutes, with only "taken once":** the first version of this page. The old window may
  be busy at that minute, the owner may type in it later, and old agents may still run.
- **The desktop app's scheduled task:** also a new session from a note, with the same risk of two writers, and it runs only
  while that app is open.
