# Why a card asks

Status: **decided**, 2027-01-01 (B-651-T05), but for the one action under "Put to the owner" (B-651-T16). The owner, 2026-12-30: "not sure should be asking most of times". Every action that can stop for an approval card stands here with its reason. `test/card-reasons.test.ts` reads this page and refuses an action without one.

## The reasons

- **Messages to people**: somebody else reads it, and it cannot be taken back.
- **New permissions**: it changes who or what may act, or brings code from outside.
- **A merge**: it changes what every project runs. NERV's own lander merges without a card what a second model approved; these are the owner's own presses.
- **Moves something real**: a printer, a page or a desktop acts at once.
- **Memory**: what NERV keeps about the owner is only what the owner agreed to.
- **The owner's own press**: a job or a batch uses tokens that do not come back, and a stopped one loses its run. The card says what a press or a request in chat will do before it happens. A queue that the owner saved does it without a card.
- **Public at once**: it appears on GitHub before the owner saw it.
- **Another base**: the request can be anything that base may do, so nobody here can say that it can be undone; this card is its only question.

## The actions

Cards pressed or refused by hand, or left until they ran out, from 2 December 2026 to 1 January 2027. What went on alone under a standing approval is not counted. No number: none in that time.

| Action | Why it asks | Asked | No | Ran out | Last |
|---|---|---|---|---|---|
| `coding.push_pr` | Public at once | 159 | 1 | 8 | 2027-01-01 |
| `coding.start_job` | The owner's own press | 86 | 0 | 0 | 2026-12-14 |
| `queue.start_batch` | The owner's own press | 36 | 0 | 2 | 2026-12-17 |
| `kaji.run` | Another base | 15 | 0 | 0 | 2026-12-28 |
| `coding.install_package` | New permissions | 12 | 0 | 0 | 2026-12-30 |
| `memory.remember` | Memory | 8 | 0 | 3 | 2026-12-28 |
| `coding.stop_job` | The owner's own press | 2 | 0 | 0 | 2026-12-18 |
| `pilots.create` | New permissions | 1 | 0 | 0 | 2026-12-02 |
| `coding.followup_job` | The owner's own press | | | | |
| `queue.set`, `queue.change`, `queue.go_on`, `lane.approve`, `policy.lower_sync`, `pilots.promote`, `pilots.split`, `pilots.merge`, `pilots.tools` | New permissions | | | | |
| `memory.edit`, `memory.forget_episode`, `memory.restore_episode`, `docs.save`, `docs.edit` | Memory | | | | |
| `gmail.send`, `gmail.draft` | Messages to people | | | | |
| `coding.approve_pr`, `github.land_pr`, `github.train_add` | A merge | | | | |
| `printer.start`, `printer.pause`, `printer.resume`, `bambu.handoff`, `browser.click`, `desktop.record`, `desktop.replay` | Moves something real | | | | |
| `solution.reorder_pr`, `solution.positions_pr`, `solution.area_edit_pr`, `solution.notes_pr`, `solution.runner_pr`, `solution.new_record_pr`, `github.update_branch`, `github.rerun_failed` | Public at once | | | | |

Two more asked in that time and are not in the table: an older card that allowed a queue to go on (27, all yes, the last on 2026-12-23; the saved queue replaced it), and a print request (3, all yes), which asks only when it comes from something read outside NERV.

An action that asks nothing by itself also gets a card when the request holds text from outside (a mail, a page), when it repeats one that failed, or after too many refusals.

## What the numbers say

- The starts stopped asking by themselves: since the owner's saved queues start their own batches, none was asked for after 17 December.
- Opening a job's pull request is what is left: 104 cards from 25 December. Since the owner's yes of 30 December a new draft that changes only files the harness lists needs none. What still asks: a change of `.github/`, `.harness.json`, an agent's folder, or a file that makes a program fetch or run something (packages, settings that load code); a listed file that a light reader would pass; a branch that has a pull request already; a branch that is not a job's (`coding/…`); a repository that GitHub does not say is public; and every push that is no new draft.

## What goes on alone now

Nothing more than before. The owner's rule of 2026-12-30: what was never refused and can be undone is put to them once, as one list. Of the actions that were never refused, the starts, the stops and another base's requests cannot be undone (see the reasons above), and packages and new pilots are new permissions, which always ask.

## Put to the owner

- `memory.remember`: asked 8 times, never refused, 3 ran out; `memory.forget` takes it back. Alone, NERV would keep a new fact without a card, say so in the chat, and forget it on a word. What speaks against it: three were left unanswered, and a fact read wrong would be used until somebody sees it.

Until the answer it asks as today.

## Rejected options

- **Everything that was never refused goes on alone.** Money, deleting, messages to people, new permissions and an unread merge always ask (the owner, 2026-12-30), however often the answer was yes.
- **A job's draft that changes `.harness.json` opens without a card.** That file says what is guarded and how a change is read, so a job could weaken the rules that judge its own draft; a second model's yes and green checks are no answer to that (`src/draft-push.ts`; NERV's review of #3395).
- **A job's draft that changes `package.json` opens without a card when no package changes.** Its scripts run on GitHub as soon as the checks do, before anybody read them.
- **The reasons in the code.** Nothing would use them yet: B-651-T07 writes them on the cards from one table, and the test then reads that table.
