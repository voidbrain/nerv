# Four levels for how much NERV may use (F-273)

Status: the levels and their limits are **decided** by the owner (chat, 2026-12-23 and 24). The **first part** has passed its
security review (F-273-T02, 2026-12-24) and may be built. The **later part** is **proposed**: it has its own review first
(F-273-T18). The owner answered its three questions on 2026-12-30: yes to each recommendation. Nothing is built.

## The levels

One switch in the header, beside the usage rings. Normal is the default.

| | Low | Normal | High | Ridiculous |
|---|---|---|---|---|
| Order for new jobs | Local models, then subscriptions | Subscriptions; local for small jobs | Subscriptions, moving to another with room | Every subscription to 100%, then paid API |
| 90% of the five hours | Pause until the reset | Pause until the reset | New jobs move; with no room elsewhere, pause | Go on, if the check below allows it |
| 90% of the week | Ask | Ask | New jobs move; with no room elsewhere, ask | Go on, if the check below allows it |
| Paid API in any 24 hours | None | After a yes, up to 5 dollars | Up to 5 dollars | Up to 20 dollars |
| Queues at most | 1 | 3 | 5 | 6 |
| Ends | When changed | When changed | When changed | After 24 hours or when its job is done; the level before returns |

"Pause" and "ask" are those of [session limits](session-limits.md), for sessions, queues and keeper jobs together. The yes on
Normal lasts until that subscription's window renews.

**Only new jobs move,** and a queue only between two jobs. A running job never moves, and a coding session never does: that
could put two sessions on one branch, and the guards against it are not designed (F-272-T09, F-272-T10). So at 90% a session
pauses or asks on High too, and no session gets paid API use from a level.

## Built in two parts

| Part | What | Hours |
|---|---|---|
| First | Low and Normal, the most queues at once, the switch. Every queue keeps its own agent. **No paid use beyond today's:** a queue the owner saved on the API agent works as now on Normal and waits on Low. Local models are not yet chosen by a level | 16.5 |
| Later | Its security review, the allowed list and moves, High, the new money rules, Ridiculous, a level for one queue or job | 21 |

Before the review the whole was 26.5 hours. It is now 37.5, and 0.5 of the owner's. The switch shows High and Ridiculous as
not available until they are built. **The server refuses to save a level that is not built yet, whatever the page sends.** A
stored one counts as Normal, and needs a new Save once it is built.

## At every level

- **What may be used, never what may be done.** The code that decides about cards never reads the level. Printing, deleting,
  publishing and every other card ask as before.
- **No work goes to a model too weak for it.** The tier is checked at every move, and again against the model that really
  answered; another model stops the job. Work with no strong enough model waits and says why. The paid API agent has no
  strong model today, so a strong job waits for a subscription even with money left.
- **Only allowed agents.** The owner's list names agent, provider and model, for each project. Nothing is on it by default.
- **A sandbox at least as strict.** Work moves only to an agent whose sandbox allows no more than the one it leaves: files,
  network and commands. `opencode-local` has none, so it keeps its own card for each job (B-447-T06) at every level. On Low,
  "local first" therefore asks for each job, and only after the local model's trial.
- **Never buys.** No extra subscription use, credit or plan is bought or turned on.
- The limits per job, free disk, GitHub's load and the open-PR limit hold as before.

## Money

One total for queues, keeper jobs and every other coding job, over all providers and all the owner's NERV bases. The cloud
models of chat are **not** in it: they keep their own spend window (F-140-T03).

1. **One window: any 24 hours in a row,** for the 5 and for the 20 dollars; the 5 are part of the 20. Today's code counts the
   5 by calendar day; this replaces it. Spending counts until 24 hours after its request ended. An entry dated in the
   future counts too. No level ever allows more than 20.
2. **The amount** on Normal and High is the lower of `apiCredit.dayUsd` (which may be up to 100) and 5. Ridiculous has its own
   amount, 20 at most.
3. **Reserved before it is sent.** Before each paid request NERV reserves the most it can cost, its input and its largest
   possible answer, in one transaction with the total, for all processes. What does not fit is not sent. When the answer is
   counted, the rest is given back. A cut-off or uncounted answer costs the most it could. A request that uses something the
   price table does not cover (a paid tool, a faster service) is not sent.
4. **Only through NERV's proxy,** and only to a model with a known price. No price, no count or a spending record that cannot
   be read: no paid use.
5. **The clock.** If the Mac's clock runs backwards, or differs from the provider's by more than 10 minutes, Ridiculous ends and
   paid use stops until the owner says go on. It is compared before the first paid request after each start or sleep, and with
   the latest time NERV has stored.
6. **A restored database** may have lost spending: no paid use for 24 hours after it. How a restored copy is
   recognised is found first, with a record outside the database; if it cannot be told, no paid use for 24 hours.
7. **One paying base.** The owner names one NERV base that may use paid API; the others never do, so nothing must be agreed
   between bases that cannot reach each other. If that base is away, there is no paid use. Another base becomes the paying
   one only by the owner's choice on it, and starts paying after 24 hours. The choice is tied to that Mac, not only to the
   base's name: a copied home does not pay.
8. **A second guard outside NERV:** the owner sets a spending limit at each provider (F-273-T17).

Today's proxy checks the budget only before each request, so requests sent together pass it: in the review six at once with a
1 dollar budget counted 6.24. That fault is fixed on its own (B-603); F-273-T09 builds on the fix. High's paid use stays off
until the stops of rules 5 to 7 are built (F-273-T16).

**Past 90% of a subscription** NERV first checks that extra paid use is turned off there. If it is on, or cannot be read, the
90% holds and one card asks.

## What saving a level approves

Saving a level is the owner's approval of what the table says for it, up to its maximum and no further.

- **Who:** only a page or phone session, by the rules of [the queue setting](queue-setting-approval.md). Refused: a chat
  message, a model's tool call, MCP, a job, another base, the admin token.
- **How:** the level, its approval and its Ledger entry are written together. The page sends the level it saw, and the save is
  refused if that has changed. Going up asks for one confirmation that shows what is approved, and sends one message to the
  phone. For Ridiculous it says that this goes above the owner's own daily setting. Going down works at once.
- **What approves nothing:** a restored copy, a changed row, an old page. A row changed without an approval counts as the
  lower of that row and the last approved level; with none approved, as Normal, or Low if it is Low. A level that cannot be
  read counts as Low.
- **Running jobs** are never stopped by a lower level; it applies to the next job.

### The rules it changes

| Rule | Kept | Replaced |
|---|---|---|
| "Never a silent switch" of agent, subscription or payment (F-221-T02) | On Low and Normal: another agent is only offered | On High and Ridiculous: the saved level is the yes, for new jobs and agents on the list only. Each move is on the River and in the Ledger, with from, to and why |
| "A count change approves only the added queue" (B-479, F-268, #2530) | For each queue's own setting: a new or changed queue needs its own Save | For how many approved queues run at once. A level adds no queue, approves none, removes none; those over the maximum wait and say so |
| A mid job steps down to a small model when nothing else is left ([F-248](../design/F-248.md), "Runner choice per job") | The tiers and the pay order | The step down, for queues and keeper jobs: the job waits |

What a queue's Save already allows, to push its branch and open its PR, also holds after a move, with the queue's limits. The
PR names the agent that did the work.

### Ridiculous

- It is set for one job, or until 24 hours are over. The end is stored as a time when it is set; a restart, a sleep or setting
  it again does not give more money, and only the owner can set it again.
- **At the end** only requests already sent are finished. A paid job stops there, its work saved on its branch. Sessions over
  90% pause at their next step.
- **The level before** returns only if its approval is still valid; otherwise Normal.
- At 90% a session writes its note and goes on. If the subscription stops it at 100%, it stays stopped with its note. A queue's
  job that is cut off is started again by another agent only after NERV has seen the first one end.
- One message when the last job is counted: what was done and what was spent.

### One queue or one job with its own level

It changes the order, the moves and the paid use of that queue or job. The number of queues, the money and the allowed list
stay global: one job on Ridiculous spends from the same 20 dollars.

## What gets weaker

- On High and Ridiculous the code of a project goes to a provider the owner did not pick for that job. The list, for each
  project, is what limits this.
- An agent program that runs as the owner, outside the sandbox, can open a page session (known from F-268). With a level it
  could reach the 20 dollars and the agents on the list. The message to the phone shows a raise; the tap in question 3 would
  stop it.
- On Ridiculous the subscriptions can be empty for the owner's own sessions, up to the end of the week.

## Questions for the owner

**Answered** 2026-12-30 in chat, "groups 1 and 2 ok": all three as recommended (F-273-T03).

1. Which agents may work move to? **Recommended:** a list for each project with agent, provider and model; only those signed in,
   whose trial is done and whose sandbox is at least as strict as the agent they replace.
2. May one queue or job have a higher level than the global one? **Recommended:** yes, with its own Save, inside the global
   number of queues, money and list.
3. Does a raise to Ridiculous also need a tap in Telegram? **Recommended:** yes. Needed before F-273-T10.

## For the builder

- One function gives use, wait or ask, with the reason (F-273-T06). It reuses the holds of `src/window-hold.ts` (F-268-T07,
  F-272-T11) and the pay order of F-248. How many queues run inside the maximum is F-274.
- `runnersWithRoom` (`src/queue-health.ts`) counts room up to 100%. High needs room under 90%: give it the limit, do not copy it.
- The build must not pass on the word of this page: each numbered money rule and each refused source has its own test.

## Rejected

- A level that also loosens cards: what may be done and what may be used are different questions.
- A calendar day: twice the amount could go in one night.
- Splitting the 20 dollars between bases: it works too, but the owner must keep the shares right. One paying base is simpler.
- Moving a running session at 90%: two sessions could work on one branch.
- Stopping jobs when the level goes down: work would be lost to save little.
- Ridiculous without an end: it would be forgotten on.
