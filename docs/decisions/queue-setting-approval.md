# A queue the owner has set needs no card (F-268)

Status: **decided** by the owner on 2026-12-23, in chat; the coordinator session confirmed the details on the same day.
Built in F-268-T03, F-268-T04, F-268-T05 (the use limits), F-268-T07 (the 90% rule) and F-268-T08 (its buttons on the
River) and F-268-T14 (the steps of a switched batch count towards the job limit).

## The owner's words

- "we need to change this thing. work has to be done, dont need auth card. they have cost limits"
- On a dollar cap per queue: "we already have daily cap. why would i need to add a queue cap? subscription still burns
  tokens, the per job limits should cover all"

## Decision

1. The queue that the owner saves on the signed-in page is the approval. It goes through the gate and into the Ledger
   with that source: who, when, which queue, runner, model and limits. The gate is never passed by.
2. No queue card and no night card, and no new card after a number of steps, a model the owner changed, a restart, an
   update or Resume. Pause and Stop work at once: neither lets a step start. The PR of a job that has
   finished opens also while the queue is paused, and after it was removed, reached its end or was saved again: only Stop
   holds it.
3. The limits stop the work: the time per job, a use limit per job for every runner that can have one, the daily and
   per-job API credit (`apiCredit.dayUsd`, `apiCredit.jobUsd`), a subscription's own limits, the open-PR limit and free
   disk space. A queue needs no dollar cap of its own; one that is set still holds (F-213-T06).
4. Still asking, by day, and only that step waits: a push that touches `.github/` or guard files (B-447-T01; since
   2026-12-30 a new draft with files that the harness only lists goes out, B-651-T05, `src/draft-push.ts`, but not with
   package files and lockfiles, settings that load code or plugins,
   Git's own settings and hooks, and what an agent or an editor starts) and an
   opencode-local job (B-447-T06). Nothing merges without CI and review. Cards of other actions do not change.

## What it replaces

| Before | Where |
|---|---|
| The queue card, approved only by a tap in Telegram | F-185-T34; F-223-T09 for queues only: lanes keep the tap |
| One card for the night | F-185-T35 |
| An end after 12 hours when none is set | B-447-T04 answer "1 B", B-447-T05 |
| Resume, a changed model or a used-up number of steps asks for a new card | F-185-T34 |

## What gets weaker

The Telegram tap was there because an agent with a shell on this Mac can read the admin token and act as the owner's
page ([lane approval](lane-approval.md), "An agent approving its own lane"). Without the tap, such an agent can set a
queue. The code can keep out chat (it only proposes, see Details), models' tools, MCP calls, other bases and sandboxed jobs, which cannot read the token.
It cannot tell a program that runs as the owner, outside the sandbox, from the owner.

## Details

- The admin token (the CLI, `/api/…` with the token) does not approve a queue; only a page or phone session does. A
  program that has the token can still open such a session, so this is a hurdle, not a wall.
- The permission outlives Pause and Stop, so Resume, and every change of a night queue, also take a page or phone
  session; the admin token still pauses, stops and freezes the next batch, which gives nothing a permission does not.
- A Save ends the queue's earlier permission in the same transaction when it turns the queue off, sets an end that has
  passed or an agent with cards of its own.
- A Save that changes a queue's agent or end, or turns it off, also ends a batch that has a card of its own (the two
  cards below): it starts no more steps, and a card still waiting is declined, so a late tap starts nothing. A running
  job goes on and hands in its work.
- A queue whose number of steps is used up starts nothing more until the owner saves it again. A Save while its last job
  still runs counts, and allows that number of steps again.
- The Ledger keeps the dollar limits that apply to that agent, and a cap of the queue's own that is set or taken away. The
  message and the Run panel show the API credit's limits in force, so a missing setting is seen.
- Each new or changed permission sends one plain message that names the queue, agent and model, so a change the owner
  did not make is seen.
- A higher number of queues approves none: the number names no agent. The added queue has NERV's default agent and
  waits for its Save on the River, whose line names the queue and any paid work (B-604-T03). A queue added with an agent
  the owner chose for it is approved by that Save.
- A queue the owner asks for in chat is a card (F-185-T31, `queue.change`): Misato proposes it, and nothing is saved
  before it is approved on the signed-in page or the paired phone, which then saves that one queue as the River's Save
  does, with source `owner-setting:card`. Telegram, the admin token, the CLI, a wall panel and another base can only
  refuse it. The card binds what the queue was: when it changed since, nothing is saved.
- Only the changed queue is approved, not the whole saved page: the page saves every setting at each change, and an
  old page can send old values.
- A step's own runner, which an agent writes in the task file, does not choose the runner: the queue's does.
- Queues saved before the change, a restored copy and a new main base wait for one Save. The page says what to press.
- Two use limits per claude job, for two kinds of money. On the subscription: `claudeJobUsd`, 6 dollars when none is set,
  at list price: nobody pays them while paid extra use is switched off in the Claude account; when it is on, a job that
  passes the plan's own limit can cost real money, up to this limit. A job that used more than 3 is told and goes on. A
  queue saved before takes the limit of today, without a new Save. On paid API credit:
  `apiCredit.jobUsd`, 1 dollar when none is set. The owner on 2026-12-31, "worth alert without blocking?" and "yes, build
  both limits": with one limit of 3 dollars for both, 17 subscription jobs were stopped in two weeks, most of them with
  their work written (F-268-T16; F-268-T02 has the measured use, B-582 what happens at the limit).
- The other agents take no limit in their command. Their time is their use limit: 30 minutes, then the job is stopped,
  its work is kept on its branch and the queue takes the next step. Codex: whether it reports tokens before its end is
  not checked yet (F-268-T09), so its use at the stop is not measured. OpenCode reports none. Antigravity reports each
  step's tokens as it works, so a stopped job says what it used; a limit in tokens waits for measured jobs (F-268-T10).
  When agy changed while its job ran, or left something running, NERV takes no commit from it, also at the time limit
  (B-493-T06, B-493-T10).
- When the day's API credit refuses a job or cuts it short, the step waits, with no card, and starts again when there is
  credit for a whole job: the next local midnight at the latest. What the job had written stays on its branch.

## The two cards that remain

Both came from an owner answer from before 2026-12-23; he was asked again, and both stay (2026-12-30 in chat, "groups 1 and 2 ok", F-268-T12).

| Card | Why it asks | Without it |
|---|---|---|
| A queue on opencode-local asks for each batch | OpenCode has no sandbox here, so its job can read and change what the owner's own account can, the NERV database and the admin token included. The other agents' jobs run in a sandbox. Owner 2026-12-18, "2 B" (B-447-T04, B-447-T06) | A local model working from a step's text has the owner's rights with nobody looking first. A sandbox for OpenCode would remove the reason |
| A queue held by its provider's limit offers another agent with room (F-221-T02) | The other agent is not the one the owner saved for the queue, and it can use another subscription or be opencode-local. Owner 2026-12-16, "Any runner", with his tap for each switch | The queue waits for the reset and goes on by itself, also when nobody answers the card, so the card only offers to be faster. A list of agents the owner allows for each queue would replace it |

As built (F-268-T11): a batch approved by one of these cards starts no step after the queue's end time, and NERV asks for
no new card after it (a switch offer included); a running job finishes and hands in its work. A queue on opencode-local
also holds to its step limit, counted from its Save. The steps of a switched batch count towards the queue's step limit
(the owner on 2026-12-24: a limit of 5 means 5 in all, whichever agent did them; built in F-268-T14): a step tried on
both agents counts once, the last job goes on and hands in its work, no start goes past the limit also on an approved
card, and the queue then waits for a Save, which counts anew. The count is on each job, so a restart or a new card for
the batch changes nothing of it; jobs from before that was built count as their card said, not at all. The card says that the end and the limit hold, in one
sentence, in English and Italian. Stop or a changed Save still ends the batch at once.

## At 90% of a subscription's window

The owner on 2026-12-23, to "Should the queues stop at 90% of the subscription window": "OK but i can override".

- At 90% of the five-hour window no queue on that subscription starts a job; a running one finishes. They go on by
  themselves when the window renews. Queues on another subscription or on the API key are not touched.
- "Go on anyway" lifts it for one queue until its subscription's window renews, never for longer: the next window has its
  own 90%. Only a page or phone session can press it; it is written in the Ledger and can be taken back. No card asks for
  it. The River says which queues wait and which go on, with one button per queue. (Until 2026-12-24 the plan was one
  press for every queue on the subscription.)
- A press counts only for the window it was pressed for: when the limit renews early, the new window ends later, and 90%
  holds again. When the readings name no reset, or one too far ahead, two windows cannot be told apart, so the press ends with the first
  reading that is more than five minutes newer. A queue that is removed, or whose agent changes, loses its press.
- Going on past 90% can also run past 100%, which costs money if the owner has switched on paid extra use in the
  subscription account. NERV cannot see that for sure, so the River's line says it beside the buttons.
- A window ends at most five hours after its reading, whatever reset the reading names. A reading dated more than five
  minutes ahead counts as no reading. The queue's line names the time of the reading.
- The same rule and number hold for Misato's keeper jobs ([coordinator session](coordinator-session.md)).
- When there is no reading, the newest is over a day old or it has no five-hour window, the queues run and NERV says so once: a failed read must
  not stop the work. A window that renewed after its last reading counts as free.
- NERV reads what the Claude Code status line and the Codex collector wrote. A window that fills while neither writes is
  not seen; the provider's own limit then stops a job, and the queue waits for its reset as before.
- Steps: F-268-T07 (service) and F-268-T08 (River).

## Rejected

- A dollar cap for each queue, with no start without one: the owner, 2026-12-23 (above).
- Starting queues without the gate and the Ledger: nobody could see later why a job ran.
