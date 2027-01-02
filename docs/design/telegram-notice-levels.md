# Telegram notice levels (F-249-T01)

2026-12-22, read from `src/` at `3db74a3c1`. Status: decided by the owner on 2026-12-22. F-249-T02 built the levels (`src/notice-levels.ts`); the line numbers are from before it.

**Decision (owner, 2026-12-22):** "Telegram list ok" and "telegram list ok", answering "Is the Telegram list OK with my
two changes: 'update available' sent at once, and 'job failed' sent at once for jobs you started by hand?". Against the
first proposal, 20 moves from info to important, and 38 is important for a job the owner started by hand and stays info
for a queue's job. Every other level is as proposed.

| Level | What it means | What Telegram gets |
|---|---|---|
| **important** | the owner must act, something is broken, or the owner set this reminder or timer | at once: the phone first, Telegram after 10 minutes unopened |
| **info** | an outcome, a recovery, or a problem NERV retries itself | the daily digest; the dashboard at once |
| **debug** | a trace of what NERV is doing | only with the setting at `all`; the dashboard always |

`/log` sets the detail of chat replies and is not part of this. Example texts are shortened and use invented names.

## Quiet hours

**Decision (owner, 2026-12-23):** "i am still receiving telegram notification in silent hours". Asked what may still come
at night, the owner said yes to "reminders and timers you set yourself", "security warnings, and serious alarms from things
like the grow tent" and "a warning that NERV itself is down", and no to cards: "you will not wake me up to auth a card".
It replaces "cards are never held" (B-446-T01), important notices at once also at night (F-249-T02, and 51) and the 07:00
summary for 13 (F-135-T06).

In the quiet hours (`watch.quietHours`), whatever `notices.telegramLevel` says:

- **At once:** 2, 3, 8, 11, 13 (level **urgent** in the code: important, and also at night) and 18b, which the updater
  sends itself because NERV is stopped. 12 and 18 wait: when NERV can send them, it is running.
- **At once, as the owner is awake:** the answer to what they write or tap in the chat, and a card from that request, for
  30 minutes after their last message there.
- **Everything else waits**, on Telegram and on the phone, and is in the inbox and on the dashboard at once.
- **When they end:** one message with what is still unread, together with the daily digest if that is due then. It goes to
  Telegram only, as the digest does; without Telegram it stays in the inbox. Then each card that still waits, with its
  buttons, and only the first with a sound. A card answered, void or replaced meanwhile is not sent.
- **A held card's time** counts from the end of the quiet hours. One that still has an hour then, such as a 24-hour card,
  is not moved. Two keep their own end: a card that moves a machine, here or on another base, and one
  a job's lease fixed.
- **The automatic update** does not wait for a held card, nor for a run that only waits for held cards (F-249-T04). It
  still waits for every other open run: one whose turn is not over, that has a job running or ended uncertain, or an
  action let through (by the owner or the gate) that has no outcome yet. An action whose time was up or whose result was
  lost may still run: it holds the update back for one hour, also when its run is closed. The held card is the same after
  the update. Once the updater is about to stop NERV, no action starts: an approval then decides nothing, says so, and the
  card keeps waiting (F-249-T05).
- **20, update available:** one that is found at night is told in the morning, after it was applied.
- **Another base** follows its own quiet hours, and the main base holds what it relays unless it is urgent. A card held
  only by the main base keeps the time its own base gave it. If another base takes over during the night, what this one held stays in
  the inbox and is not told again; the waiting cards are sent.

The decision is in one place for each way out: `TelegramChannel.out` for Telegram, `StorePush.queuePushFirst` for the
phone. `test/night-silence.test.ts` fails when another file calls the Bot API or sends a push.

## Notices

"Sender" is where the notice is written. Every path is in `src/`.

### Cards, reminders and the brief

| No. | Notice | Example | Sender | Level | Why |
|---|---|---|---|---|---|
| 1 | Approval card, any tool (open a PR, install a package, start or allow a queue, night facts, mail…) | "Needs you · Pattern BLUE…" with ✅ ❌ | `telegram.ts:1043`, `telegram.ts:1053` (facts together) | **important** | waits for the owner and expires |
| 2 | Reminder due | "⏰ Call the plumber" | `store-reminders.ts:270` | **important** | the owner asked for it at that time |
| 3 | Cooking timer ended | the timer's line | `cooking-pack.ts:30` | **urgent** | late is useless |
| 4 | Morning brief | "Hyuga's brief…" | `runtime-instrumentality.ts:174` | info | one a day at its set time; it can carry the digest |
| 5 | Result of a watch, or "An automatic check was interrupted" | the check's answer | `store-watch.ts:169` | info | an outcome |
| 6 | Blueprints parts check | the parts list's changes | `runtime-tools.ts:252` | info | nothing breaks if read later |
| 7 | Battery resistance check due | "Measure the resistance of…" | `batteries.ts:429` | info | due every 90 days or after enough cycles |

### Modules (Grover, FPVBuddy)

| No. | Notice | Example | Sender | Level | Why |
|---|---|---|---|---|---|
| 8 | Alert at level `bad`: raised, got worse, repeated | "Grover · Room 1: soil too dry" | `store-alerts.ts:153`, `store-alerts.ts:158`, `store-alerts.ts:161` | **urgent** | something real is going wrong |
| 9 | Alert at level `warn`: raised, repeated | "FPVBuddy: battery left charged" | `store-alerts.ts:153`, `store-alerts.ts:161` | info | goes up to 8 if it gets worse |
| 10 | Alert cleared | "Grover · Room 1 cleared after 2 h…" | `store-alerts.ts:199` | info | a recovery |

### Security, bases, backups

| No. | Notice | Example | Sender | Level | Why |
|---|---|---|---|---|---|
| 11 | Possible attack | "Possible attack: a Kaji message failed its signature check…" | `attack-alerts.ts:57` | **urgent** | security |
| 12 | A token or key was refused | "The Gmail connection was refused… Replace it: …" | `auth-failures.ts:57` | **important** | only the owner can replace it |
| 13 | Main base silent for 15 minutes | "⚠️ The main base … does not answer since…" | `main-watcher.ts:83` | **urgent** | reminders and cards are stopped |
| 14 | Main base answers again; what happened at night | "✅ The main base … answers again" | `main-watcher.ts:77`, `main-watcher.ts:118` | info | a recovery |
| 15 | Snapshot or backup copy failed two nights in a row; NERV's disk under 1 GB | "The nightly snapshot failed two nights in a row…" | `failure-tracker.ts:43` (called in `snapshots.ts`), `snapshots.ts:148` | **important** | no fresh backup |
| 16 | Update check or phone push failed twice in a row | "… failed twice in a row…" | `failure-tracker.ts:43` (called in `update-scheduler.ts`, `store-push.ts`) | info | NERV retries; Telegram still works |
| 17 | Any of 15 or 16 works again | "The nightly snapshot works again." | `failure-tracker.ts:51`, `snapshots.ts:148` | info | a recovery |

### NERV updates

| No. | Notice | Example | Sender | Level | Why |
|---|---|---|---|---|---|
| 18 | Update failed, is uncertain, or its result cannot be read | "⚠️ Update abc1234 failed: …" | `update-scheduler.ts:320`, `updater-result.ts:87` | **important** | NERV may be down or on an old copy |
| 18b | An update left NERV stopped; the updater sends it to Telegram itself, as NERV is off (B-555-T02) | "⚠️ NERV is stopped on BASE-01: its update did not finish…" | `updater-notice.ts` | **important** | nothing else can say it |
| 18c | An updater that was killed left NERV stopped or perhaps stopped, or NERV may not start while an update is held; sent as 18b is, tried again each minute until it went out (B-589-T03, B-555-T05) | "⚠️ NERV is stopped on BASE-01…" | `updater-killed.ts`, through `updater-notice.ts` | **important** | nothing else can say it |
| 19 | Update applied, refused with a next try, or skipped | "✅ Update abc1234 applied…" | `update-scheduler.ts:320`, `updater-result.ts:87` | info | an outcome |
| 20 | Update available, applied at 03:00 by default unless "wait"; notify only; cancelled | "🔄 Update abc1234 available…" | `update-scheduler.ts:368`, `update-scheduler.ts:351`, `update-scheduler.ts:289` | **important** | the owner can still say "wait" before it is applied |
| 21 | Applying now; update started | "🔄 Applying update abc1234 now…" | `update-scheduler.ts:300`, `update-scheduler.ts:320` | debug | 18 or 19 follows |
| 22 | NERV drains for an update; drain ended | "NERV is draining for an update…" | `drain-notices.ts:63`, `drain-notices.ts:47` | debug | a step on the way |
| 22b | An app or service is behind main for a day and has no permission (F-256-T18), once while it lasts | "Hobo runs 4103fa115; 7ada5ec68 is on main…" | `updater-role.ts` | info | it still works |
| 22c | After an update something does not work: it went back, waits to go back, or could not (F-256-T18) | "Coordinator is back at acb7dad18: …" | `updater-role.ts` | **important** | something may be down |
| 22d | The day's message of the project keepers: what was repaired, answered or stopped, and each question once (F-256-T13) | "Alpha: CI on main was red, repaired in #12" | `keeper-round.ts` | info; **important** when it asks | a question waits for the owner |
| 22e | What the researcher found, once a round (F-256-T16) | "Alpha: two ideas from outside…" | `research-runner.ts` | none | inbox only: nothing goes to the phone |
| 22f | What the estimator's weekly run did, or why it kept new hours back (F-258-T10) | "New hours for the open steps, 4 Jan…" | `estimator.ts` | none | inbox only: nothing goes to the phone |
| 22g | A number NERV shows differs from its source, or could not be checked, once a day while it lasts (F-256-T68) | "The number "running jobs" shows 3, its source says 2." | `nightly-store.ts` | none | inbox only: nothing goes to the phone |

### Queues

| No. | Notice | Example | Sender | Level | Why |
|---|---|---|---|---|---|
| 23 | Queue stuck on a failed step | "Q-02 is stuck on nerv:F-001-T01: …" | `queue-supervisor.ts:1590` | **important** | stopped until the owner acts |
| 24 | Queue cannot start anything | "Q-02 cannot start anything… what would unstick it" | `queue-supervisor.ts:1066` | **important** | stopped until something changes |
| 25 | "Nothing is moving": idle queue or no agent for 1 h, a set queue did not start, a self-update is uncertain | "Q-02 starts nothing since 10:15…" | `stall-watch.ts:220` | **important** | work stands still |
| 26 | "Nothing is moving": green PRs with no lander, an overdue procedure | "Bricks: 3 green PRs wait for a lander…" | `stall-watch.ts:220` | info | nothing is broken |
| 27 | Disk still low after the cleanup | "… Free space by hand; the queues stay paused" | `queue-supervisor.ts:901` | **important** | every queue is stopped |
| 28 | Disk low, cleanup running | "The disk is nearly full: 18 GB free…" | `queue-supervisor.ts:901` | info | 27 follows if the cleanup is not enough |
| 29 | Queue paused by NERV | "Q-02 is paused by NERV… resumes by itself" | `queue-supervisor.ts:852` | info | resumes alone; a hold over 2 h counts as idle and shows in 25 |
| 30 | Job ended without reporting its step | "Q-02: the job on … ended without reporting…" | `queue-supervisor.ts:1550` | info | one step waits, not the queue |
| 31 | Closing sweep: what can close, what only the owner can check | "Closing sweep: PRs that merged after…" | `queue-supervisor.ts:810` | info | already a digest |
| 32 | Step marked done from its PR | "Q-02: … marked done from its PR #12" | `queue-supervisor.ts:1549` | debug | bookkeeping |
| 33 | Queue over the open-PR limit | "Q-02 waits on bricks's 9 open PRs (limit 8)…" | `queue-supervisor.ts:943` | debug | can repeat every 10 minutes per repository |
| 34 | "Moving again" | "Moving again: Q-02 runs again" | `stall-watch.ts:171` | info | a recovery |
| 34b | A subscription has used 80% of its week (F-272-T05), once a week for each | "Claude has used 82% of its weekly window…" | `queue-supervisor.ts` | **important** | the owner may want to choose what still runs this week |

### Coding jobs and lanes

| No. | Notice | Example | Sender | Level | Why |
|---|---|---|---|---|---|
| 35 | Job needs the owner and has no card (limit hit again, could not be queued to resume, package approval without a card); session not resumed | "⏸️ … Needs attention: coding job … hit its usage limit again" | `coding-job-runner.ts:578`, `coding-job-runner.ts:618`, `session-limit-resume.ts:238` | **important** | nothing else asks the owner |
| 36 | Lane stopped by itself | "Lane L-1 stopped: two failed jobs in a row…" | `store.ts:454` | **important** | the rest of the lane does not run |
| 37 | Job done, lane finished | "✅ Q-02 · F-001-T01 · title, PR #12 · 25 min" | `coding-job-runner.ts:656`, `store.ts:536`, `store.ts:679`, `store.ts:454` | info | an outcome |
| 38 | Job failed, sent back, could not run, or its PR did not open; an approved install stopped | "❌ Q-02 · F-001-T01…" | `coding-job-runner.ts:595`, `coding-job-runner.ts:601`, `coding-job-runner.ts:618`, `coding-job-runner.ts:627`, `coding-job-runner.ts:656`, `coding-job-runner.ts:672`, `coding-job-runner.ts:809`, `coding-job-runner.ts:880`, `store.ts:679`, `store.ts:683` | **important** for a job the owner started by hand; info for a queue's job | nothing else reports a job started by hand; a queue retries, and 23 speaks if it cannot |
| 39 | Job skipped, stopped, or paused at its limit and resuming alone; session resumed | "⏭️ …", "🛑 …" | `coding-job-runner.ts:578`, `coding-job-runner.ts:640`, `coding-job-runner.ts:656`, `coding-job-runner.ts:825`, `session-limit-resume.ts:238` | info | an outcome |
| 40 | Owner-check step not added; PR not named in its record | "PR #12 is still not named… Name it by hand." | `coding-job-runner.ts:894`, `pr-threads.ts:350` | info | small, not urgent |
| 41 | Job waits on a card | "⏸️ Q-02 · F-001-T01…" | `store.ts:596`, `coding-job-runner.ts:610` | debug | repeats card 1 |
| 42 | Package installed, job restarted | "▶️ …" | `coding-job-runner.ts:634`, `coding-job-runner.ts:813` | debug | a trace |

### Landing

| No. | Notice | Example | Sender | Level | Why |
|---|---|---|---|---|---|
| 43 | Lander cannot work: no `gh`, did not start, over its time limit, an old train branch to delete | "Lander for nerv stopped before anything was pushed… Delete that branch" | `lander.ts:388`, `lander.ts:409` | **important** | nothing lands until it is fixed |
| 44 | A PR did not land | "Landing nerv#12 (coding job …) did not land: …" | `lander.ts:298`, `lander.ts:435` | info | an outcome; one per PR |
| 45 | What a lander run landed | "Lander for nerv landed #12, #13…" | `lander.ts:438` | info | an outcome |
| 46 | Lander waits for another one | "Lander for nerv is waiting…" | `lander.ts:400` | debug | tries again alone |

### Added after the list was approved

F-249-T02 (47 to 50) and B-536-T02 (52) gave these the level of the closest notice above; the owner has not been asked about them one by one.

| No. | Notice | Example | Sender | Level | Why |
|---|---|---|---|---|---|
| 47 | Update moved to the next apply hour because the hour was missed (B-526) | "Update abc1234 was not applied…" | `update-scheduler.ts` | **important** | as 20: the owner can still say "wait" |
| 48 | Update time could not be saved (B-526); once per start of NERV, until it can be saved | "… could not be saved…" | `update-scheduler.ts` | **important** | nothing is installed until it is fixed |
| 49 | Queues start nothing because GitHub is busy (F-260-T01): once after 1 h, once more after 2 h; one for all queues | "The queues start nothing since 10:15 because GitHub is busy…" | `queue-supervisor.ts` | info after 1 h; **important** after 2 h | as 29: resumes alone, and over 2 h work stands still, as 25; since 2026-12-23 it waits in quiet hours too |
| 50 | The daily digest failed for a whole day, also when `config.json` cannot be read; once, and a line on Health | "The daily digest of notices failed for a whole day…" | `failure-tracker.ts` (called in `store.ts`) | **important** | info notices reach no phone until it works; "works again" is info, as 17 |
| 51 | A landing the owner asked for himself was refused, failed or waits for something he must do (B-538-T02) | the texts of 43 and 44 | `lander.ts` | **important** | it needs the owner; since 2026-12-23 it waits in quiet hours. One that landed stays 45, info |
| 52 | An approved action did not run because NERV stopped (B-536-T02); once per action | "You approved “Water the plants”, but NERV stopped and has no record that it ran…" | `unrun-approval.ts` (called in `store.ts`) | **important** | the owner thinks it is done; only a new request runs it; it waits in quiet hours |
| 53 | The worktree sweep needs a look (B-559-T02): it failed, could not remove a leftover, did not look at one of its entries, or for three nights in a row did not reach one or could not judge a worktree; a failure also says when the copy of the tool that ran is not the one on the repository's main branch; once while it lasts | "The clean-up of old work folders and leftovers needs a look…" | `queue-sweeps.ts` (called in `queue-supervisor.ts`) | info | the next sweep tries again; 27 follows if the disk stays low. It waits in quiet hours |
| 54 | A new Claude model is in the line of one in use (F-259-T01) | "Claude has a new model…" | `model-discovery.ts` (called in `runtime.ts`) | **important** | the owner decides whether to change; it had no level, which counts as important |
| 55 | A print ended or stopped (F-121) | "The print … is finished" | `printer-end.ts` | **important** | the plate can be freed, or something went wrong |
| 56 | What happened on a job's PR | the PR's news | `pr-poller-start.ts` | info | an outcome |
| 57 | A repository's own Git settings need an answer before its jobs start | the question | `git-settings.ts` | **important** | its jobs wait |
| 58 | A session paused at its limit was not taken up after the reset | "The session … did not go on" | `session-pauses.ts` | **important** | it waits for the owner |
| 59 | A finished job's Open PR card could not be proposed | "Its Open PR card could not be proposed…" | `job-pr.ts` | as 38 | a kind of 38 |
| 60 | The nightly copy or clean-up failed, or works again | the texts of 15 and 17 | `nightly-store.ts` | as 15 and 17 | the sender of 15 and 17 since the nightly work moved there |
| 61 | A pull request that comes on the owner's list, or all of one day in one notice (F-192-T06) | "alpha#12 does not land and is on your list: …" | `landing-service.ts` | info | an outcome, as 44 |
| 62 | A review: its findings, one kept from the page, late or failed three times, the day's tokens passed while reviews still run (once in 24 hours), the use of the subscription unreadable for 30 minutes (F-192-T04, F-192-T21) | "The review of alpha#12 is late…" | `review-jobs.ts`, `review-start.ts` | **important** when somebody must act; info for a review that only says so | as 43: nothing lands without a review |
| 63 | An update of an app or a service: one that waits for the owner's word (F-256-T18) | "… Update it, or allow its updates, in Health." | `updater-start.ts` | info | as 20, one for all |
| 64 | An update that did not work or did not start, or was put back (F-256-T18); the result of NERV's own | "The update of … to abc1234 did not work…" | `updater-start.ts` | **important** | something is broken |
| 65 | NERV is silent, seen from outside it (F-256-T30): at once, then once a day; a message of the machine itself, not Telegram, because NERV may be down | "NERV did no round for an hour…" | `silent-look.ts` | **important** | nothing else can say that NERV is down; the owner said yes to it at night |

Important: 1, 2, 3, 8, 11, 12, 13, 15, 18, 20, 23, 24, 25, 27, 35, 36, 38 (started by hand), 43, 47, 48, 49 (after 2 h), 50, 51, 52, 54, 55, 57, 58, 62 (when somebody must act), 64, 65. Info: 4 to 7, 9, 10, 14, 16, 17, 19, 26, 28 to 31, 34, 37,
38 (a queue's job), 39, 40, 44, 45, 49 (after 1 h), 53, 56, 61, 62 (a review that only says so), 63. Debug: 21, 22, 32, 33, 41, 42, 46.

## The two changes

- **20, update available.** It is sent from 20:00 and applied at 03:00 by default. In a morning digest it would arrive
  after the update, too late to say "wait" from the phone. The cost is up to one message a day.
- **38, a failed job.** A queue's job is retried, and 23 is sent when the queue is stuck. A job the owner started by hand
  has no queue behind it, so its failure is sent at once. The decision does not name a lane's job: F-249-T02 treats it
  as info, because 36 is sent when the lane stops. The changes the owner asks for on a queue's job count as started by hand.

## Phone push and the digest

**Decision (owner, 2026-12-22):** the owner wrote "i see web push on safari (authorized) too every telegram notif". The
push-first rule was explained, with the question whether to build it this way; the answer was "ok":

- Important notices keep the F-004-T09 rule of 2026-11-25: push first, a Telegram copy after 10 minutes if the push was
  not opened and the item not read.
- The daily digest goes to Telegram only, once, with no push and no second copy.
- Info and debug notices go to neither channel one by one.
- Coding-job notices go to Telegram only, as before; their level applies there and they get no push.

Counts from the live database for the 7 days before: 627 brief notices pushed, 602 of them also sent to Telegram about
10 minutes later, and 463 coding-job notices on Telegram only.

## Not in the list

- **Answers to the owner:** chat replies, the result after a button, the follow-up after an approval
  (`telegram.ts:681`), a photo's outcome, and "I was offline when you sent that".
- **Inbox only, never sent:** a clear the owner caused (`alert_inbox`) and overdue procedures of repositories no queue
  works on (`brief_inbox`).
- **Releases:** no code in `src/` sends a notice when a release fails. The step's example "a failed release" has no
  sender today.

## How a notice reaches Telegram

Senders write to the inbox (`deliveries`): `StoreInbox.addBrief` (`store-inbox.ts:134`), `Store.addCodingJobNotice`
(`store.ts:396`), and the reminder, alert, battery and lane inserts named above. `TelegramChannel.deliverOnce`
(`telegram.ts:1025`) reads it every 2 seconds and sends each item once. Cards are read from the pending approvals
instead. A base that is not the main one relays through the main base's bot (`telegram.ts:568`), with the same notices.

Facts for F-249-T02:

- With a phone subscribed to push, reminders, `brief` and `alert` items go to the phone first and to Telegram after 10
  minutes unopened (`telegram.ts:1139`). A filter in Telegram alone would leave the push buzzing, so the level has to
  apply before both.
- Most notices are written as plain `brief` text. Nothing on the inbox item says which kind it is, so each sender has to
  pass its level; it cannot be read back from the kind.
- Some senders put two levels in one message: 25 with 26, and 27 with 28. These need splitting.
- 38 needs to know who started the job. `CodingJobNotice` (`coding-job-notice.ts:10`) names the queue but not a lane, and
  the lines at `coding-job-runner.ts:809` and `store.ts:683` carry no notice data at all.

## How many on 2026-12-19

Not taken. The owner decided the levels without them. The numbers are only in the live inbox, which also holds the owner's messages, and this step was told not to
read it. This command, run by the owner on the main Mac, prints counts per stored kind and no text:

```bash
sqlite3 -readonly ~/.nerv/nerv.sqlite "SELECT kind, count(*) FROM deliveries WHERE date(created,'localtime')='2026-12-19' GROUP BY kind"
```

Expected: one line per kind, such as `coding_job|40`. It counts inbox items, not Telegram sends, and cannot split `brief`
or `coding_job` into the numbers above.
