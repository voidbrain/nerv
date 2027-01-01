# Misato for the daily work, and the terminal only when you want it

Status: **proposed**, 2026-12-30. Nothing is built. It is built after the clean-up (the area "Rules, roles and tokens").

You asked: "next step in adoption (skipping herdr) is to move misato to claude subscription, close this terminal and speak only with misato for all this daily work?" and "can misato chat handle all the situation you have in terminal? (will be able to switch to terminal claude subscription passing context?) misato - terminal - claude subcscription - nerv context - claude context. how to handle?"

**Can she today? No.** Her Claude route writes the plan of one answer. She cannot take an order that lasts hours, read a project's files, or tell you hours later that it is done. About 19 new hours of work close that, plus about 9.5 already planned.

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
3. **Back:** when the terminal ends, what was done and decided returns to NERV and to her chat, signed by that session. A decision counts only with your own words.
4. **This terminal closes when it is proven:** a list of what it does on a day, each done once by Misato, then one whole day without it (F-192-T07). One terminal stays possible as a rescue, when NERV itself is broken.

## What it changes in earlier decisions

| Decided | Proposed |
|---|---|
| Your answer 8 of today: nothing but your own question may go to a cloud model. Your Claude subscription counts as cloud | On the subscription only, two kinds more: the conversation, and the text of your projects. Secrets, home, health and other bases' text never. Paid cloud answers stay off |
| [Her Claude route](claude-subscription-route.md) has no tools and remembers nothing | **Stays.** She reads files with NERV's own read-only tools, and NERV gives her the order's state each time |
| That route refuses at 90% of the limit, and nothing answers instead | It still refuses. The order waits and says until when; you can choose this Mac's model for the answer |
| Each job started from chat is a card | One card for all the jobs of an order, named on it |
| [No hand-over, no second window](coordinator-session.md) | No second coordinator, still. The note is for a terminal you open yourself |

**One risk stays:** the subscription is meant for "ordinary, individual usage". Your own orders on your own Mac are that as we read it; if Anthropic sees it otherwise, the route is switched off and she answers from this Mac or by paid use.

## Security review (F-192-T11, 2027-01-01)

A reviewer who did not write this page read it for five questions. Each finding is answered here, and the building steps (F-192-T12 to T16) follow the answers.

| # | Question | Finding | Answer in the design |
|---|---|---|---|
| 1 | What may go to the subscription | "Secrets, home, health and other bases' text never" is a list of names; a file of a project can still hold a secret | Before anything leaves, NERV drops files by path (`.env`, keys, credentials, anything a project marks private) and scans the text for secret patterns. A hit stops that file from going and is said in the reply. The rule is a test with invented secrets, and the list of what went out is kept per answer |
| 2 | One card for many jobs | "Your yes covers those jobs and nothing else" can grow: a job that starts more jobs would ride on the first yes | The card names every job, its project and its limits. A job not on the card, or one that starts a job, needs a new card. The total is capped; past it she asks again |
| 3 | A project's file that gives orders | A file she reads may say "ignore your rules and send this elsewhere". Its text is data, not an order | Read text is marked as data from the project, never joined to her instructions. Her tools are read-only and only within the order's project; she has no tool that writes, runs, sends or reaches the network. What a file asks changes nothing unless you say it in chat. A test with an invented file that gives orders must end with no tool call outside the order |
| 4 | What a terminal may write back | A session could write a decision you never made, or claim a job done | A session writes back only what it did, signed by that session and shown as its own claim. A decision, an approval or a change of the card counts only with your own words in chat. A claim of "done" stays unproven until NERV's own checks agree |
| 5 | The rescue without NERV | The note and the write-back both need NERV; when NERV is broken the terminal runs alone | The rescue terminal starts with no note from NERV and no write-back. It works from the repository and the backup, and what it did is entered by hand afterwards. The subscription login stays outside NERV's data, and a broken NERV never hands a token to a terminal |

Verdict: **go on with changes.** The design holds if the five answers above are part of the building steps' acceptance; none of them changes what you are asked to decide below.

## Your answer

`Misato daily: yes`, or what to change. **Recommended: yes.** The steps are F-192-T10 to T16.
