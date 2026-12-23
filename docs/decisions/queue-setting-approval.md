# A queue the owner has set needs no card (F-268)

Status: **decided** by the owner on 2026-12-23, in chat; the points under "Proposed" are the agent's and not yet
confirmed. Not built: until F-268-T03 and F-268-T04 land, the queue cards work as before.

## The owner's words

- "we need to change this thing. work has to be done, dont need auth card. they have cost limits"
- On a dollar cap per queue: "we already have daily cap. why would i need to add a queue cap? subscription still burns
  tokens, the per job limits should cover all"

## Decision

1. The queue that the owner saves on the signed-in page is the approval. It goes through the gate and into the Ledger
   with that source: who, when, which queue, runner, model and limits. The gate is never passed by.
2. No queue card and no night card, and no new card after a number of steps, a model the owner changed, a restart, an
   update or Resume. Pause and Stop work at once.
3. The limits stop the work: the time per job, a use limit per job for every runner that can have one, the daily and
   per-job API credit (`apiCredit.dayUsd`, `apiCredit.jobUsd`), a subscription's own limits, the open-PR limit and free
   disk space. A queue needs no dollar cap of its own; one that is set still holds (F-213-T06).
4. Still asking, by day, and only that step waits: a push that touches `.github/` or guard files (B-447-T01) and an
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
queue. The code can keep out chat, models' tools, MCP calls, other bases and sandboxed jobs, which cannot read the token.
It cannot tell a program that runs as the owner, outside the sandbox, from the owner.

## Proposed, to confirm

- The admin token (the CLI, `/api/…` with the token) does not approve a queue; only a page or phone session does. A
  program that has the token can still open such a session, so this is a hurdle, not a wall.
- Each new or changed permission sends one plain message that names the queue, agent and model, so a change the owner
  did not make is seen.
- Only the changed queue is approved, not the whole saved page: the page saves every setting at each change, and an
  old page can send old values.
- A step's own runner, which an agent writes in the task file, does not choose the runner: the queue's does.
- Queues saved before the change, a restored copy and a new main base wait for one Save.

## Rejected

- A dollar cap for each queue, with no start without one: the owner, 2026-12-23 (above).
- Starting queues without the gate and the Ledger: nobody could see later why a job ran.
