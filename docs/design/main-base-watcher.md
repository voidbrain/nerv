# Who notices that the main base is down (F-135-T01)

Proposal of 2026-12-09, for the owner's choice in F-135. Today nothing outside the NERV process tells the owner that the
main base (NERV-01, Neo Tokyo-3) is down, hung or asleep: launchd restarts a crash, not a hang or a powered-off Mac.

## The watcher: a standby base over the Kaji line

Every enrolled base already sends and receives a Kaji heartbeat every 30 s (`HEARTBEAT_MS`, `src/kaji-link.ts`). Each
base keeps, per peer, a count of missed heartbeats in a row (`KajiLink.mark`) and records an outage through
`port.reachability(peer, false, at)` after the online window (`ONLINE_MS`, 90 s, so 3 misses); the first answer after
that closes it (`reachability(peer, true, at)`). The watcher reuses exactly this:

- **Who watches:** the base named standby for the main (`nerv kaji standby`), else every other enrolled base, with the
  first by base ID speaking so the owner gets one notice, not one per base.
  As built in F-135-T02: the first other base by ID speaks, because only the main knows which base is its standby.
- **What it sends:** one Telegram message after the silence limit, naming the main base and when it was last heard, and
  one recovery message when heartbeats return, with how long it was silent. No repeat per missed beat. Telegram is the
  channel because the one-channel rule lets a standby speak while the main is offline; the main's own inbox is the
  thing that is down.
- **What it does not do:** it does not promote itself or take the main's work. Promotion stays the owner's choice
  (the incidents guide, "The main Mac is down").

The phone PWA is not the watcher: a web app cannot run in the background on iOS, so it would notice only while open.

## The silence limit and the recovery rule

| Proposal | Silence before the notice | Why |
|---|---|---|
| **A (recommended)** | 15 minutes | Longer than a lifecycle update's stop, backup, build and start (a few minutes, a 60 s git fetch budget each try), longer than a Kaji reconnect (90 s) and a Mac waking from short sleep; short enough that a reminder due in the next hour is still caught. |
| B | 5 minutes | Faster, but an update or a slow restart can page the owner. |
| C | 60 minutes | Quietest, but an outage in the evening can swallow a reminder. |

The main tells its peers before a planned stop (an update or `nerv service stop`) in its last heartbeat, with an
expected time back; the watcher waits for that time plus the limit before it speaks. Sleep counts as down: a sleeping
Mac delivers no reminders, so the owner should know; the owner who sleeps it every night can choose C, or a quiet window
(no notice between 23:00 and 07:00, one summary at 07:00).
Since 2026-12-23 (F-249-T03) the notice also comes at night: the owner wants "a warning that NERV itself is down" then.

The notice also says that Grover and FPVBuddy alerts are not being delivered while the main base is silent (F-135-T07): module alerts go through the main base.

Recovery: one message when the first heartbeat returns after a notice. A return before the limit sends nothing.

## A single base

With one base there is no watcher: nothing on the same machine can report that the machine is off. What stays covered:
a crash (launchd restarts it, and the restart is in the chronicle), a failed nightly job (B-161), a failed update (its
own notice after the restart). What is not: a hang of the whole process, a Mac asleep or powered off, a network outage.
The Health page and `nerv doctor` say so on a single base ("no second base watches this one"), rather than hiding it.

## Owner question

Which silence limit: A (15 min, recommended), B (5 min) or C (60 min)? And should sleep page you at night, or wait for a
07:00 summary?

Answered 2026-12-09 in chat: A ("15min is ok") and "wait for a 07:00 summary". F-135-T06 builds it
(`mainWatchQuiet` in `src/main-watcher.ts`): between 23:00 and 07:00 in the owner's time zone no notice and no recovery
message is sent; the first heartbeat round from 07:00 sends one summary naming each silence that ended at night, with its
start, end and length, and the usual notice for a main still silent.
