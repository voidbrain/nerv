# Threads, waits, PR events and agent identity, local only (F-173-T01)

Status: **accepted** (owner, 9 December 2026): the three questions at the end take their recommended answers (B, the `gh` poll; 4 hours by day; yes, only its own thread). Nothing here is built yet. F-173-T02 to F-173-T05 build it.

## Problem

Four ideas from vercel/board fit NERV (owner 2026-12-03, "all 4 ideas"). Its hosting does not fit: NERV stays local-first.

1. An agent that needs the owner stops, or guesses. It cannot ask and wait for the answer.
2. Merge-when-green polls GitHub for PR checks and reviews, and no other part of NERV sees them.
3. The ledger, the inbox and PRs do not consistently say which agent and model acted, and on whose behalf.
4. Records and steps have no discussion thread.

## 1. Threads and messages

A **thread** belongs to one subject:

- a step (`nerv:F-173-T02`);
- a record (`coordinator:F-033`);
- a pull request (`voidbrain/nerv#1329`).

One subject has at most one thread. The thread is created when it gets its first message.

Two new tables live in NERV's SQLite (`nerv.sqlite`), next to the inbox (`deliveries`):

| Table | Columns |
|---|---|
| `threads` | `id`, `subject_kind` (`step`, `record`, `pr`), `subject` (the reference above, unique), `created` |
| `thread_messages` | `id`, `thread_id`, `kind`, `author_kind`, `actor` (JSON, section 4), `body`, `created`, `answers` (the question's id, for an answer), `wait_until` (for a question) |

A message's `kind` is one of `message`, `question`, `answer`, `event` (section 3) or `decision`.

The rules:

- Messages are never edited or deleted. A correction is a new message.
- A `decision` is a message the owner marks as deciding. It becomes evidence in its record through the owner-notes path that already exists (F-169-T04: one PR per repository, behind the Orange card). It is copied out; nothing else in a thread leaves the base.
- A step's thread and its record's thread stay separate. The Workshop side panel (F-173-T05) shows the step's thread and links the record's.

## 2. Waits: an agent asks and waits

A coding job that needs the owner posts a `question` on its step's thread, then waits.

- **The inbox.** The question goes to the owner's inbox (`deliveries`, kind `question`) and to Telegram when Aoba runs. It shows the step, the agent and model, and the question.
- **An answer given before the wait still counts.** The wait looks for the first owner message in the thread created after the question, not after the moment the agent started waiting. So an answer posted while the job was still writing its handoff is not lost.
- **Timeout (day).** If no answer arrives by `wait_until`, the job **parks**: it ends its session with a persisted handoff (F-128-T02), its state reads *waiting on the owner*, and it resumes in a fresh session when the answer arrives. A parked job never guesses. Recommended `wait_until`: 4 hours (question 2).
- **Night.** Inside the owner's quiet hours, the question is recorded for the morning, as the night rules already do. The job parks at once instead of holding its session, and the runner takes its next queued item. The inbox delivers the question when the quiet hours end.
- **Resumption.** The answer, and only the answer thread, goes into the resumed session's prompt.

## 3. PR threads: checks and reviews as events

Each PR a NERV job opens gets a thread. Changes in its checks, reviews and merge state are appended as `event` messages.

- Each event has a state label: `checks pending`, `checks failed`, `checks passed`, `changes requested`, `approved`, `conflict`, `merged` or `closed`.
- Only a change appends an event. A poll that finds nothing new writes nothing.
- Waits use the events. `tools/merge-when-green.mjs` and a job waiting on its PR read the thread instead of polling GitHub themselves.

Where the events come from (question 1):

| Option | How | For | Against |
|---|---|---|---|
| **A. GitHub webhook through a tunnel** | A public URL (Tailscale Funnel or a similar tunnel) forwards GitHub's webhook to the base. NERV checks the HMAC signature. | Events within seconds | A public endpoint on the owner's machine; a webhook secret to keep and rotate; missed deliveries while the Mac sleeps still need a catch-up poll |
| **B. `gh` poll inside NERV (recommended)** | One poller, with the owner's existing `gh` login, reads only PRs that have a thread and are open. It uses conditional requests (ETag), so an unchanged answer costs no rate limit. Every 60 s while a job waits on a PR; every 10 minutes otherwise. | Nothing exposed; no new secret; catches up after sleep by design | Up to a minute late while waiting; the owner's rate limit is shared (small: open PRs only, ETag) |

The recommendation is **B**: nothing leaves the machine and nothing listens publicly. A later move to A changes only the event source, not the threads.

**Code** (F-173-T03): `src/pr-threads.ts` (`PrThreads`, `PrPoller`, `prLabel`); `coding.push_pr` opens the thread, the nervous process runs the poller. Not yet: ETag requests and merge-when-green reading the threads.

## 4. Agent identity everywhere

One **actor** value names who acted:

```
{ kind: 'owner' | 'agent' | 'nerv',
  agent?: 'claude' | 'codex' | 'opencode' | …,
  model?: string,
  onBehalfOf: 'owner' | <queue or schedule name>,
  jobId?: string }
```

- For a coding job, the actor comes from the job itself (`CodingJobSummary`: agent, model, step), never from what the agent writes about itself.
- `onBehalfOf` is `owner` when the owner started the job or approved its card. It is the queue's name (for example `queue B`) when a queue started it.
- **Where it appears:**
  - every thread message;
  - every inbox line;
  - every ledger note a job writes;
  - every PR a job opens, as one line in the body and a commit trailer (`Acted-By: claude claude-opus-5-5 for owner, job <id>`).
- F-173-T04 adds the field and a test across job → ledger → inbox → PR body.
- **Code** (F-173-T04): `src/actor.ts` (`Actor`, `codingJobActor`, `actorLine` in English and Italian). `CodingJobs` builds the actor from the job record (`onBehalfOf` is `owner`, or `queue <n>` from `startQueueStep`) and keeps it on the job summary; the EVA receipt's detail, the job view's closing line and the Open PR card's body end with "Acted by: …"; the inbox line keeps it in `delivery_actors` (base-local, not in the replicated coordinator tables) and the simple page's inbox shows it under the line in the page's language. Not done yet: the commit trailer (the agent makes its own commits) and thread messages (F-173-T02).

## 5. Privacy: nothing leaves the machine

- Threads, messages and events live only in the base's SQLite. They are never mirrored to GitHub comments, the Coordinator or another base.
- The one copy out is a `decision` becoming record evidence, through an owner-approved PR.
- A thread's text reaches a model only in two cases:
  - a local route;
  - the agent that asked, which receives the answer to its own question (question 3).
- Backups and retention follow the inbox's rules (F-137).

## Order of work

1. F-173-T04: identity, the smallest change, used by the rest.
2. F-173-T02: questions and waits, with the inbox and the parked state.
3. F-173-T03: PR events, from the source the owner picks.
4. F-173-T05: the Workshop side panel.

F-173-T06 (autorun) stays later.

## Questions for the owner

1. **PR events:** (A) a webhook through a public tunnel, or (B) a `gh` poll inside NERV? Recommended: B.
2. **Wait by day:** how long does an agent wait before it parks? Recommended: 4 hours. At night it parks at once.
3. **Answers to a cloud agent:** may an answer go to the cloud agent (Claude, Codex) that asked the question, inside its own session? Recommended: yes, only the answer thread of its own question.
