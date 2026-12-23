# A coding session at its subscription's limits (F-272)

Status: the thresholds and the order of the choices are **decided** by the owner (chat, 2026-12-23 and 24). How a paused
session starts again is **proposed**, with one question to the owner. Nothing here is built.

This page is the level Normal of [the four levels](usage-levels.md). It holds for the coordinator session and its agents
together: they use the same subscription.

## What happens

| | 80% | 90% |
|---|---|---|
| Five hours | No new agent starts; the running ones finish | Finish the step, save, write the note, pause; go on once after the reset |
| Week | The owner is told once, with the reset day | Finish the step, save, write the note; one card asks him |

The card's choices, in the owner's order: 1 wait for the reset; 2 hand over to another subscription; 3 paid API use inside
the daily 5 dollars; 4 go on with the last 10%. No answer is choice 1. Never a silent switch (F-221-T02).

Queues and keeper jobs hold at both 90% lines too and follow the same card (owner, 2026-12-24). On a reading that is old or
missing, the session goes on and says so once.

## How a paused session starts again

**Proposed:** the session wakes itself in its own window; if that window is gone, NERV starts one new session from the note.

1. When it pauses, the session records the pause and its note in NERV, then sets one wake-up in its own window for three
   minutes after the reset, with the agent program's own one-time schedule. It then does nothing.
2. When it wakes, it first **takes** the pause in NERV. Taking works once. Then it goes on where it was, with its whole
   conversation, in the window the owner knows.
3. If nobody has taken the pause 15 minutes after the reset, NERV takes it and starts one new session from the note, in the
   background, listed in the agent program's own session list. An old window that wakes later finds the pause taken, does
   nothing and says so. The owner gets one message either way.
4. The coordinator starts its agents again from the note. Nothing else starts them.

At 100% Claude Code already waits and goes on by itself in an open window (on by default since 2.1.234). So a session that
ran past 90% without a pause is left to it: no pause recorded, nothing for NERV to start.

### The three ways compared

| | Resume without a window (today, F-090-T04) | New session from the note | The session's own wake-up |
|---|---|---|---|
| What the owner sees | Nothing while it runs; then the last answer in NERV's inbox | A new session in the program's list, which he can open and answer | The same window goes on; he can type at any time |
| What is lost | Work past the time limit; a permission question has nobody to answer it | The conversation; only what the note says is kept | Nothing |
| Its cost | Reads the whole old conversation again | Reads the note: the least | Reads the whole old conversation again |
| Window still open | **Two writers on one branch** | Safe only because the pause is taken once | It is that window |
| Window closed, or Mac restarted | Works | Works | Does not start |
| Mac asleep at the reset | Starts after waking: NERV looks every minute (not tested) | The same (not tested) | Started after waking in the test |

### The test

2026-12-24, in temporary folders, with NERV's real resume code and database and a small **stand-in** for the agent, which
writes a file and commits it, three times. No real agent and no running service was used.

| Case | Result |
|---|---|
| Resume, normal | Three pieces committed. No notice while it ran, one at the end |
| Resume, longer than the time limit (0.7 s in the test, 5 minutes in NERV) | Stopped after one piece, the second left uncommitted. The notice says it "was not resumed" and nothing starts it again |
| Resume while the window is open and goes on too | Both wrote the same conversation and committed to the same branch; the window's session failed in the middle of its second piece. The notice said all was well |
| Resume with uncommitted work in the folder | Ran, and did not mention it |
| New session from the note, the old window wakes later | The first takes the pause and finishes; the window stops at once |
| Own wake-up; NERV looks after | The window finishes; NERV finds the pause taken |
| Own wake-up, window closed | Nothing started; NERV then took the pause and a new session finished |
| Own wake-up, stopped over the reset, as in a sleep | Started when it went on again |

The stand-in proves the order of events and NERV's part. "Take once" and the wake-up were small stand-ins too, not NERV
code. What the real programs do comes from Claude Code's documentation, read the same day: the one-time schedule fires
only while the session is open and idle, one conversation resumed twice can lose messages, and `--bg` lists a session the
owner can open. The first real pause (F-272-T08) must confirm: the wake-up after a sleep, and `--bg` started by a service.

### What the build must do (F-272-T03 and F-272-T04)

- The pause is taken in one transaction, by the session or by NERV, and only once, also after a restart of NERV.
- One new session at most, only in the recorded folder and branch, with the permissions a session normally starts with,
  never more. Its prompt is the checked note, not free text. A changed branch, a missing folder or uncommitted work the
  note does not name: nothing starts, one message.
- Before it starts, a new reading under 80% and room in the week. Else one message.
- The five-minute time limit of F-090-T04 is not used for these sessions. For other recorded sessions its notice must say
  that work was cut off, not that nothing ran.
- NERV can start only agents it has a command for. A session of another program is woken by its own window or by the owner.

## Question for the owner

May NERV start the new session by itself when the window is gone? **Recommended: yes**, once per pause, with a message. If
no, NERV sends the message only, and he opens the session himself.

## Not here

How a session behaves is the same in every project, so asking for the reading, pausing and the wake-up are a proposal for
project-harness (F-272's notes). A program without a one-time schedule goes straight to step 3.

## Rejected

- **Resume without a window:** two writers when the window is still open, a time limit that cuts work, and nothing for the
  owner to see. It stays for sessions recorded by hand.
- **Only the session's own wake-up:** a closed window or a restarted Mac would leave the work standing, most of all over a
  week.
- **Only a new session from the note:** it loses the conversation when the window is there and can simply go on.
- **The desktop app's scheduled task:** also a new session from a note, but it runs only while that app is open, and a run
  the Mac slept through can be skipped.
