# Four levels for how much NERV may use (F-273)

Status: the levels, their limits and the 20 dollars are **decided** by the owner (chat, 2026-12-23 and 24). The consent
rules are **proposed** and wait for the security review (F-273-T02) and the owner's two answers (F-273-T03). No code before.

## The levels

One switch in the header, beside the usage rings. Normal is the default.

| | Low | Normal | High | Ridiculous |
|---|---|---|---|---|
| Order | Local models, then subscriptions | Subscriptions; local for small jobs | Subscriptions, moving to another with room | Every subscription to 100%, then paid API |
| 90% of the five hours | Pause until the reset | Pause until the reset | Move; with no room elsewhere, pause | Go on |
| 90% of the week | Ask | Ask | Move; with no room elsewhere, ask | Go on |
| Paid API | None | After a yes, inside 5 dollars a day | Up to 5 dollars a day | Up to 20 dollars in any 24 hours |
| Queues at most | 1 | 3 | 5 | 6 |
| Ends | When changed | When changed | When changed | After 24 hours or when its job is done; the level before returns |

"Pause" and "ask" are the pause and the one card of [session limits](session-limits.md), for sessions, queues and keeper
jobs together. On Low the card does not offer paid API. The yes on Normal lasts until that subscription's window renews.

## At every level

- **What may be used, never what may be done.** Printing, deleting, publishing and every other card still ask.
- **No work goes to a model too weak for it.** It waits and says why. The tiers are those of
  [Misato's page](../design/F-248.md); security reviews need a strong model. The paid API agent has no strong model
  today, so on Ridiculous a strong job waits for a subscription even with money left.
- **Only agents the owner allowed** (first question below), and local models only after their trial. Until then Low uses the
  subscriptions.
- **Never buys.** No extra subscription use, credit or plan is bought or turned on.
- **No reading is no permission:** with unknown use, work may go on where it is, as today, but does not move to paid API.
- The limits per job, free disk, GitHub's load and the open-PR limit hold as before.

## Money

- One total for queues, keeper jobs and sessions, over all providers. Subscriptions are not counted.
- What running jobs may still use is reserved before a new one starts, so the total cannot pass the limit. At the limit no
  new paid job starts; a running one goes on to its own job limit.
- 5 dollars is per calendar day, as today (`apiCredit.dayUsd`). 20 dollars is for any 24 hours in a row, with the 5 inside
  it, so a run over midnight cannot spend it twice. Setting Ridiculous again does not start it afresh.
- A cost that is not known counts as the job's whole limit.

## What saving a level approves

Saving a level is the owner's approval of what the table says for it, up to its maximum and no further.

- **Who:** only a page or phone session, by the rules of [the queue setting](queue-setting-approval.md). Refused: a chat
  message, a model's tool call, MCP, a job, another base, the admin token.
- **How:** the level, its approval and its Ledger entry are written together. Going up shows what is approved and asks for
  one confirmation; each raise also sends one message to the phone. Going down works at once.
- **What approves nothing:** a restored copy, a changed row, an old page. Without a valid approval the level is Normal, or
  Low if Low was stored.
- **Running jobs** are never stopped by a lower level; it applies from their next step.

### The two rules it changes

| Rule | Kept | Replaced |
|---|---|---|
| "Never a silent switch" of agent, subscription or payment (F-221-T02) | On Low and Normal: another agent is only offered | On High and Ridiculous: the saved level is the yes, for allowed agents only. Not silent: each move is on the River and in the Ledger, with from, to and why |
| "A count change approves only the added queue" (B-479, F-268, #2530) | For each queue's own setting: a new or changed queue needs its own Save | For how many approved queues run at once: the level's maximum covers it. A level adds no queue, approves none, removes none; those over the maximum wait and say so |

A job that moves takes the queue's limits and permissions with it. Permissions never grow with a move: an agent that cannot
keep them is not used for that job.

### Ridiculous

- It is set for one job, or until the 24 hours end. The end is stored as a time when it is set; a restart, a sleep or a
  clock set back does not move it later.
- At 90% a session writes its note and goes on. If the subscription then stops it, only the running step is lost, and
  another agent takes the branch from the note.
- One message at the end: what was done, and what was spent.

### One queue or one job with its own level

It changes the order, the moves and the use of paid API for that queue or job. The number of queues and the money stay
global: one job on Ridiculous spends from the same 20 dollars. Whether it may be higher than the global level is the second
question.

## What gets weaker

- On High and Ridiculous work reaches an agent and a provider the owner did not pick for that job, so the code of a private
  project goes to that provider. The list of allowed agents is what limits this.
- An agent program that runs as the owner, outside the sandbox, can open a page session (known from F-268). With a level it
  could reach 20 dollars in 24 hours and every allowed subscription. The message to the phone at each raise shows it.
- On Ridiculous the subscriptions can be empty for the owner's own sessions, up to the end of the week.

## For the security review (F-273-T02)

Try to: raise a level without a page or phone session; use a queue's own level to pass the global money; keep Ridiculous
alive, or shorten its 24 hours, by the clock, a restart or by setting it again; pass the limit with six jobs that start
together; move to an agent that is not allowed or has fewer guards; use the level's approval for a queue nobody saved; read
a level as permission to do something. Also judge whether a raise to Ridiculous needs more than one confirmation.

## Questions for the owner

1. Which agents may work move to? **Recommended:** only those signed in whose trial is done.
2. May one queue or job have a higher level than the global one? **Recommended:** yes, with its own Save, inside the global
   number of queues and money.

## For the builder

- One function gives use, wait or ask, with the reason, for queues, keeper jobs and sessions (F-273-T06). It reuses the
  90% of `src/window-hold.ts` (F-268-T07) and the pay order of F-248.
- `runnersWithRoom` (`src/queue-health.ts`) counts a subscription as having room up to 100%. High needs room under 90%, and
  Ridiculous 100%: give it the limit, do not copy it.
- The 5 dollars is counted by day in `src/claude-sdk-runner.ts`, with held amounts. The 24 hours need the time of each
  spend, not its day.
- How many queues run inside the maximum is F-274, later.

## Rejected

- A level that also loosens cards: what may be done and what may be used are different questions.
- 20 dollars a calendar day: 40 could go in one night.
- Stopping jobs when the level goes down: work would be lost to save little.
- Ridiculous without an end: it would be forgotten on.
