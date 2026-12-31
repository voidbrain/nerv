# GitHub: the database first (F-280)

Date: 2026-12-31

Status: **accepted in its direction** (owner, 31 December 2026: "since all the work is from this mac, would a db first to query solve it? (with fallback for shared and colleagues working)", then "yes, repair the reader now and plan the rest. pay attention to the db first, local, remote, shared, sync, github, up to date, already handed, etc"). Built so far: only the repair B-653.

## Problem

GitHub gives one account 5,000 points an hour for its GraphQL questions. NERV, four queues, each lander and each agent on the Mac ask it separately, often the same thing. On 31 December the limit was used up by about 10:15: the queues stood still and a landing was given up after ten refusals. Nothing said who spent it.

Recorded from 10:52 for seven minutes, with two landings and the queues at work: 894 calls, 462 of them GraphQL. With GitHub's own price for each question that is about 520 points, or 4,500 an hour:

| Who asked | What | Points in 7 minutes |
|---|---|---|
| A landing's look at the verdicts (`src/lander.ts`), before B-653 | each of its six pull requests whole, and the steps it changes, every 30 seconds; 16 different answers were asked for 90 times | 180 |
| The thread reader (`src/pr-threads.ts`), before B-653 | every open pull request of every project, each minute while one landing waits | 139 |
| The lists of the reviewer and of the landings (`src/review-reads.ts`, `src/queue-land.ts`) | all open pull requests of each project | 79 |
| The stall watch (`src/stall-watch.ts`) | all open pull requests of each project with their checks, every 5 minutes; it did not know the limit before B-653 | 50 |
| All others | the lander's tool, merges, agents, sessions | about 75 |

Not in those seven minutes: the count of waiting checks (`src/github-busy.ts`, 13 points, asked before a queue starts a step, at most every 3 minutes) and the landing page (`src/pr-rows.ts`, 1 point for each pull request, 31 for a list, while somebody looks at it).

GitHub was seen to answer from two counts that renew at different times, so one number read by hand proves little.

## Decision

**Programs ask NERV's database. One reader asks GitHub.**

### Who holds the truth

| What | The truth | The copy |
|---|---|---|
| Pull requests, checks, reviews, merges | GitHub | NERV's database, with the time it was read |
| Records, steps, decisions | Git, on `main` | the live index |
| Who has taken a step | the claim, which is pushed to GitHub | the live index |
| Jobs, queues, what waits for the owner | NERV's database | nowhere |

A copy is never changed by itself. What NERV does on GitHub (open, merge, close) is done there first; its row is then marked as old and read again.

### How fresh an answer must be

Each row says when it was read. Who asks says how old it may be.

| Use | May be |
|---|---|
| A page or a count for the owner | 5 minutes; the page says the time when it is older |
| A lander that waits for checks | 1 minute, only for its own pull requests |
| **Before a queue starts a step, before a merge, before a branch or a pull request is closed, before a step is closed** | **never from the copy: GitHub itself, at that moment** |

The lander can ask NERV just before each merge, but that question is not switched on yet: F-191-T26 has the order. Until then the look at the verdicts while a landing runs is the last one, and F-280-T04 must not make it slower.

When the row is too old, the reader asks once, and everybody who wants the same thing gets that one answer.

### How the reader asks

It asks over REST with the mark of its last answer (ETag). GitHub answers "nothing new" without counting it, and REST has a limit of its own. The checks are read by commit. A check that ended can be started again on the same commit, so "ended" is final only once the pull request is merged or closed; after a restart by NERV or a lander, and while somebody waits, they are read again. Whether GitHub can merge a pull request, and its review decision, do not stand in the REST list: they need a read of that pull request, done when it changed or somebody waits for it. What somebody waits for comes first; the rest waits while the limit is short.

### Shared work: another computer, a colleague, a second base

- Each computer has its own copy. Copies are **not** sent from one to the other: they have the same source, and a second path would bring two truths.
- So a change that somebody makes elsewhere arrives with the next read, at the latest after the time in the table above. That is why a merge always asks GitHub itself.
- **NERV is off, does not answer, or is not installed:** the program asks GitHub directly, as today, and says so once. A colleague needs no NERV.
- **Already handed out:** NERV reads the claims today but writes none for its own jobs; F-280-T06 builds that. Before a job starts, its claim is taken on GitHub, not only in the database. Two computers that want the same step at once: one gets it, the other takes the next. An open pull request that names the step counts as taken as well.

## Not chosen

- **GitHub tells us by itself (webhooks).** It needs an address of the Mac that the internet can reach. It can come later as a faster way to know, with the same database behind it.
- **The live index holds this as well.** It reads each project every 5 minutes and rebuilds; a landing needs a minute. It already asks only for what changed and stays as it is.
- **More accounts or a paid plan.** That hides the waste.

## What would show that it works

A normal working day with four queues and two landings stays under 1,500 GraphQL points an hour, no landing ends because of the limit, and the page of the limit names each spender.

## Steps

F-280-T01 the counter, T02 the table and its reader, T03 the local answer and the fallback, T04 NERV's own readers, T05 the landers, T06 shared work, T07 the check that keeps it so, T08 the look at a real day. B-653 repaired three spenders ahead of them.
