# The coordinator session in NERV (F-192)

Status: **decided** (owner 2026-12-19; recorded in F-192-T01 on 2026-12-21): one agent, Misato, is the coordinator and keeper, on a model chosen automatically per keeper job; there is no separate coordinator window or handoff. Sections 2 to 5 below are the 2026-12-14 proposal, kept as dated history; the answers and the build plan are in "Owner answers" at the end and in [docs/design/F-248.md](../design/F-248.md).

> Proposed on 2026-12-30, not decided: Misato takes the daily work, and a terminal the owner opens from her chat starts with a note NERV writes ([Misato for the daily work](misato-daily-work.md), F-192-T10). There is still no second coordinator.

## Problem

Owner 2026-12-09 (option 1: "will i have a coordinator too? speak only with him? will be misato?"): a Claude Code
session in a terminal does the coordinating work today: it lands PRs in trains, resolves conflicts, records follow-ups,
reconciles records, answers plan and forecast questions, and runs the queues. Misato runs on a local model too weak for
that, and automatic job selection waits for 🚦 Coordinator:F-019. Nothing in NERV owns the role.

## 1. The brief

The coordinator is a coding-agent session whose instructions are this repository's own: `AGENTS.md` (and the
procedures it routes to), with its "What the agent does on its own, and what it asks first" list as its brief. No
second rule set: a brief of its own would drift from `AGENTS.md`. On top of it, one paragraph says the role:

- **On its own:** run the landing queue (`node tools/merge-when-green.mjs`, trains), resolve conflicts on PRs it or a
  queue opened, record follow-ups found on the way, reconcile and close records whose evidence is in, start and watch
  queue batches (`nerv queue N next`, the batch reports), answer plan, forecast and "what next" questions from the live
  index order.
- **Asks first:** everything `AGENTS.md` lists as ask-first (owner decisions marked 🧑, repository settings, rewriting
  published history, deleting what it did not create), releases (one OK per version, except the standing Harness OK),
  and any change to an adopted feature plan.
- **Never:** what `AGENTS.md` lists as never; it never touches the live service's install folder.

## 2. Runner and model

The `claude` CLI on the owner's subscription, in a NERV terminal window on the owner's base (F-174-T02's pty), with
the strongest model the subscription offers: the role is judgement (what lands, what conflicts, what to ask), the
review-model tiering keeps the strongest model for that, and its work is mostly reading, so tokens matter less than
mistakes. Not the API-credit `claude-sdk` runner: that credit is a fixed promotion meant for self-contained queue steps.
Not a job: a job is one step in a sandboxed worktree that cannot push or land, which is exactly what the coordinator
must do. It runs in the primary checkout's sibling folder `~/Projects/NERV/coordinator-session` (a plain checkout kept on
`main`, never the service's install folder), and works in worktrees like any session.

## 3. One session a day

A standing session per day: started on the first request of the day (or by the owner), with a fresh context, and ended
at the day's end or when its context passes three quarters of the window, writing a handoff note
(`docs/agents/task-context.md`) the next one reads first. Long-lived sessions drift from the rules (the 2026-12-14
handoff ended on rule drift); a fresh context per day keeps the rules loaded. After a restart of the base, F-192-T02
reopens the window in the same folder and the session reads the last handoff.

## 4. How Misato hands off

Misato keeps the chat. A request she cannot do (landing, a conflict, a record change, a plan question that needs the
repositories) becomes a **coordinator request**: one line in NERV's SQLite with the owner's words, the chat it came
from and a state (waiting, taken, answered). Misato says in chat that she passed it on. The coordinator window gets it
as its next prompt; when it is done it answers through `nerv coordinator reply <id> "…"`, and the answer appears in the
same chat as Misato's message, marked as the coordinator's. A request waits while no session runs, and the chat says so
("the coordinator starts at …"). F-192-T03 builds it with a join test across chat, the request store and the window.

Which requests go: landing and conflicts, record and backlog changes, plan and order questions, queue starts. Which
stay with Misato: reminders, the inbox, cooking, FPV and everything else she does now.

## 5. Limits

The session counts against the subscription's usage like any session; the header's usage rings (F-170-T06) show it.
It stops taking requests when the five-hour window passes 80 % and says so in chat with the reset time, so the owner's
own sessions keep the rest. At most one coordinator session runs at a time.

## Owner questions

1. **Runner and model:** the `claude` CLI on the subscription with the strongest model (recommended), or another
   (claude-sdk on API credit, Codex)?
2. **Cadence:** one session a day with a handoff note (recommended), or one session per request?
3. **Handoff:** the requests in section 4 go to the coordinator and the rest stay with Misato: yes, or a different
   split?
4. **Limits:** stop taking requests at 80 % of the five-hour window (recommended), or another share?

Copy-paste answer: "F-192: 1 yes, 2 yes, 3 yes, 4 yes" (or the changes).

## Owner answers (recorded 2026-12-21, F-192-T01)

1. **Runner and model:** answered 2026-12-19: no single coordinator model; each keeper job gets a tier automatically
   (strong for design and security reviews, mid for quick reviews and fix-back), with the pay order credit expiring
   first, then subscriptions within their limits, then the API, and an owner override from Misato's ⋯ menu.
2. **Cadence:** not answered directly; inferred from answer 1 and 3, cheap to undo: there is no standing session,
   each keeper job is its own fresh-context job, so no daily handoff note is needed.
3. **Handoff:** answered 2026-12-19: no second agent; Misato does chat and the keeper work, which shows in the agents
   panel (F-174-T07).
4. **Limits:** answered 2026-12-21 (owner in chat, "is past 90%"): a keeper job does not start on a subscription past
   90 % of its five-hour window; the owner changes the share from the ⋯ menu. The daily limit on paid API use is 5
   dollars, approved the same day ("5$ day ok"). The daily keeper token budget is in
   [docs/design/F-248.md](../design/F-248.md), "Token budget per day".
