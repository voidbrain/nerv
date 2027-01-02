# B-651: every approval card in five lines

Status: **approved** (2027-01-01, "approve the 3 proposals."). Drawing for the owner before B-651-T07, T08 and T09 build it. Open [cards.html](cards.html) in a browser: 16 kinds of card in Telegram and in NERV, in English and Italian; the same card in the River, in the light theme and on the phone; the button Change…; and an approval of a text. The jobs, people and numbers are invented, and the words are proposals.

NERV's cards are drawn by hand with the look and colours of 🧱 Bricks' `bx-card`, `bx-button` and `bx-input` (theme Simple). No new part is needed. Telegram's look is its own.

Two pictures of it: [the first five kinds](kinds-1440.png) and [the same card elsewhere, Change… and a text](change-1440.png). Looked at in a browser on 2026-12-31, at 1440 and 390 px: nothing is cut and nothing runs out of the page. The five lines wrap to seven to ten rows on a narrow card. "Pull request", "job" and "commit" (cards 3 to 7) are words of programmers: the owner says whether they stay.

## The five lines

```text
Q-02 · 𖣂 NERV
F-900-T02 · The list keeps its order
Open the pull request of this finished job?
Why: it changes 1 file that decides which checks run.
Approve: it opens on GitHub; nothing is merged. Reject: nothing is sent; the work stays on this Mac.

[Approve] [Reject] [Change…] [Details]
```

1. The queue or who asks, then the project with its icon.
2. The step, or the owner's request, with its title.
3. What is asked: one question with a verb.
4. Why it asks and does not go on alone.
5. What happens after Approve and after Reject.

The longest card drawn has 345 characters; the limit is 400. NERV writes every line from what it has checked. What the job's agent says about its own work, such as why it wants a package, is behind Details.

## The kinds, and what each covers in the code

Read from the tools that can ask in `src/executors.ts` on 2026-12-31. The names in the last column never show on a card.

| # | Card | Change… | Today's actions |
|---|---|---|---|
| 1 | Start a queue's batch | yes | `queue.start_batch` |
| 2 | Change a queue, or what may run without asking | yes | `queue.change`, `queue.set`, `queue.go_on`, `lane.approve` |
| 3 | Start, continue or stop a coding job | yes | `coding.start_job`, `coding.followup_job`, `coding.stop_job` |
| 4 | Open a job's pull request | yes | `coding.push_pr` |
| 5 | Install a package | yes | `coding.install_package` |
| 6 | Update, check again or approve a pull request | no | `github.update_branch`, `github.rerun_failed`, `coding.approve_pr` |
| 7 | Merge a pull request | no | `github.land_pr`, `github.train_add` |
| 8 | Write in the backlog | yes | `solution.*_pr` |
| 9 | Send a mail | yes | `gmail.send`, `gmail.draft` |
| 10 | Remember a fact, or save a document | yes | `memory.*`, `docs.*` |
| 11 | Start, pause or resume a print | yes | `printer.start`, `printer.pause`, `printer.resume`, `bambu.handoff` |
| 12 | Click on a page, or repeat steps on the desktop | yes | `browser.click`, `desktop.replay`, `desktop.record` |
| 13 | Act on another base | yes | `kaji.run` |
| 14 | Change what a pilot may do | yes | `pilots.*` |
| 15 | A change after reading something from outside | yes | any change that asks because of a mail or a page read before it |
| 16 | Use a program you connected | yes | the tools of connected programs |

A kind is one card with one example. Each action in it gets its own sentence in B-651-T07's table.

## Change…

- In Telegram NERV asks "What should change?" and the owner answers that message. In NERV a field opens in the card.
- The words go to the job, or to Misato when she asked. The old card counts no more.
- The new card is the same five lines; its "Why" starts with the owner's words.
- Kinds 6 and 7 have no Change…: the owner pressed the button themselves, and there is nobody to take the words.

## What the owner answered

On 2027-01-01 all three as drawn: the words stay, the whole text comes first, the expiry is behind Details.

1. **Are the lines and words right?** One yes covers all the kinds; name any that is not.
2. **A text to approve (part 4 of the drawing).** A mail or a document can be longer than 400 characters, and B-497-T06 keeps it in view. Drawn: the whole text first as its own message, then the five lines. The other way is the text behind Details, which is shorter, but then a mail can be approved unread.
3. **When the card expires.** Today's card says it; the five lines have no place for it. Drawn: it is behind Details. Expiry still never approves.
