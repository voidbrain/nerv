# Misato for the daily work, and the terminal only when you want it

Status: **proposed**, 2026-12-30; read for security on 2027-01-02, with conditions (below). Nothing is built. It is built after the clean-up (the area "Rules, roles and tokens").

You asked: "next step in adoption (skipping herdr) is to move misato to claude subscription, close this terminal and speak only with misato for all this daily work?" and "can misato chat handle all the situation you have in terminal? (will be able to switch to terminal claude subscription passing context?) misato - terminal - claude subcscription - nerv context - claude context. how to handle?"

**Can she today? No.** Her Claude route writes the plan of one answer. She cannot take an order that lasts hours, read a project's files, or tell you hours later that it is done. About 22.5 new hours of work close that (19 before the security review), plus about 9.5 already planned.

## Who holds what

| | What it is | If it is lost |
|---|---|---|
| **NERV's data** | The only lasting memory: orders, decisions, steps, findings, jobs, open questions | Restored from its backup |
| **Claude's context** | Working memory of one job or one terminal | Nothing: the next one starts from NERV's data |
| **Misato** | The one place where you talk | She goes on from NERV's data |
| **A terminal** | Your choice, for one piece of work | You go on in her chat |

## How it works

1. You give an order. She shows one card with its jobs; your yes covers those jobs and nothing else. It goes on after a restart, asks you what only you can decide, and reports once at the end with the proof.
2. **Go on in a terminal:** Claude starts there with a short note NERV writes from its data: what was asked, what is decided, what runs, what waits for you, links. Never the whole talk. What must stay on this Mac is left out, and the note says that something is.
3. **Back:** when the terminal ends, what was done and decided returns to NERV and to her chat, signed by that session. A decision it reports comes to you as a question and counts once you confirm it in NERV.
4. **This terminal closes when it is proven:** a list of what it does on a day, each done once by Misato, then one whole day without it (F-192-T07). One terminal stays possible as a rescue, when NERV itself is broken.

## What it changes in earlier decisions

| Decided | Proposed |
|---|---|
| Your answer 8 of today: nothing but your own question may go to a cloud model. Your Claude subscription counts as cloud | On the subscription only, two kinds more: the conversation, and the text of your projects. Secrets, home, health and other bases' text never. Paid cloud answers stay off |
| [Her Claude route](claude-subscription-route.md) has no tools and remembers nothing | **Stays.** She reads files with NERV's own read-only tools, and NERV gives her the order's state each time |
| That route refuses at 90% of the limit, and nothing answers instead | It still refuses. The order waits and says until when; you can choose this Mac's model for the answer |
| Each job started from chat is a card | One card for all the jobs of an order, named on it, with an end |
| [No hand-over, no second window](coordinator-session.md) | No second coordinator, still. The note is for a terminal you open yourself |

**One risk stays:** the subscription is meant for "ordinary, individual usage". Your own orders on your own Mac are that as we read it; if Anthropic sees it otherwise, the route is switched off and she answers from this Mac or by paid use.

## Security review (F-192-T11, 2027-01-02)

Read by Claude Opus 5.6 in a fresh context: not the session that wrote this page, but the same model. It read the page on `main`, the building steps and the code first, and a first review by a coding job (2027-01-01) only afterwards. It also wrote the answers below, so those wait for the review of #3436 by another reader.

**Verdict: not safe to build as first written; safe to build with the conditions below.** The base is right: Claude keeps no tool of its own, and NERV's gate stays. But "never" in the table above was a promise with nothing behind it. Each condition is now an acceptance line of the step that builds it, with a failing test first.

| What was asked | What was found | Condition | Built in |
|---|---|---|---|
| What may go to the subscription | The paid cloud and the subscription share one list of what may be sent, so a yes for one is a yes for both. An earlier message can repeat an answer about your home or health. A file can hold a secret | The subscription has its own list, with a kind of its own for project text. An earlier message goes only when NERV knows what its answer was made from, and nothing of that must stay here; not known means it stays. Keys are left out by name and hidden by pattern. Each answer can show what was sent. **Limit:** a secret that looks like ordinary words is not recognised | F-192-T13 |
| Private projects | "The text of your projects" includes private ones, and could end in a public pull request | A private project, or one NERV cannot tell, stays closed until you name it. Its text goes into no job, step or pull request of another project | F-192-T13, T12 |
| One card for many jobs | The card had no end, no stop and no total, and did not say where your yes counts | The card fixes each job, project, agent, limit, the total and an end. A job that starts a job, or a changed step, needs a new card. Stop works at once. Only you can say yes, by a way at least as strict as [for a lane](lane-approval.md): no program in a terminal, no model, no other base | F-192-T12 |
| A project's file that gives orders | "Data, not orders" was said, not how. She has NERV's tools behind the gate, and some of them send | The file's text counts as text from outside: after it, each change waits for you, and the card names the file. The words of pull requests and reviews count the same | F-192-T13, T12 |
| What a terminal may write back | A session can invent your words. And `nerv` commands do not work in a guarded terminal, on purpose | The terminal stays guarded. It gets one narrow way back: a report on its own order, nothing else. "Done" is a claim until NERV has checked it; a decision is a question until you confirm it. The note it starts from is shown to you, marked as data, and never typed in as a command | F-192-T14, T15 |
| The rescue without NERV | No gate, no guard and no record work there | The page says so, and says what not to touch. What was done comes back as a report, with no decision in it | F-192-T16 |

One more repair: F-192-T12 and T13 waited for this review but not for your answer. Now they wait for both.

## Your answer

The review changes what you are asked: a yes now includes the conditions above. Three things only you can decide:

| | Question | Recommended |
|---|---|---|
| 1 | May your conversation with Misato and the text of your projects go to Claude through your subscription, within the conditions above? | **Yes**, with private projects closed until you name each one |
| 2 | May one yes cover all the jobs named on an order's card, and for how long? | **Yes, for 24 hours at most**; then she asks again for what has not started |
| 3 | Some steps change several projects, and you said Misato takes them. May she have a Claude session that can change files for that, or does she split the step into one guarded job for each project? | **Split it.** A session with tools of its own is more than this page checked, and would need its own review. What cannot be split waits for you |

`Misato daily: yes` takes the three recommendations; or say what to change, by number. **Recommended: yes, with the conditions.** Nothing is built before your answer. The steps are F-192-T10 to T16.
