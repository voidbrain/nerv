# Misato for the daily work, and the terminal only when you want it

Status: **proposed**, 2026-12-30; read for security on 2027-01-02, safe only with the conditions below. Nothing is built. It is built after the clean-up (the area "Rules, roles and tokens"). A closed step does not prove that all is green there: that is checked by hand before the start.

You asked: "next step in adoption (skipping herdr) is to move misato to claude subscription, close this terminal and speak only with misato for all this daily work?" and "can misato chat handle all the situation you have in terminal? (will be able to switch to terminal claude subscription passing context?) misato - terminal - claude subcscription - nerv context - claude context. how to handle?"

**Can she today? No.** Her Claude route writes the plan of one answer. She cannot take an order that lasts hours, read a project's files, or tell you hours later that it is done. About 27.5 new hours of work close that (19 before the security review), plus about 9.5 already planned.

## Who holds what

| | What it is | If it is lost |
|---|---|---|
| **NERV's data** | The only lasting memory: orders, decisions, steps, findings, jobs, open questions | Restored from its backup |
| **Claude's context** | Working memory of one job or one terminal | Nothing: the next one starts from NERV's data |
| **Misato** | The one place where you talk | She goes on from NERV's data |
| **A terminal** | Your choice, for one piece of work | You go on in her chat |

## How it works

1. You give an order. She shows one card with its jobs; your yes covers those jobs and nothing else. It goes on after a restart, asks you what only you can decide, and reports once at the end with the proof.
2. **Go on in a terminal:** Claude starts there with a short note NERV writes from its data: what was asked, what is decided, what runs, what waits for you, links. Never the whole talk. What must stay on this Mac is left out, and the note says that something is. Claude in a terminal can read what your account can, private projects too, except NERV's own data: the conditions below on what may be sent bind only Misato's chat.
3. **Back:** when the terminal ends, what was done and decided returns to NERV and to her chat, signed by that session. A decision it reports comes to you as a question and counts once you confirm it in NERV.
4. **This terminal closes when it is proven:** a list of what it does on a day, each done once by Misato, then one whole day without it (F-192-T07). One terminal stays possible as a rescue, when NERV itself is broken.

## What it changes in earlier decisions

| Decided | Proposed |
|---|---|
| Your answer 8 of today: nothing but your own question may go to a cloud model. Your Claude subscription counts as cloud | On the subscription only, three kinds more: the conversation, the text of your projects, and the state of your orders, steps and jobs. What NERV read from home, health, mail or another base never goes, and known keys are hidden. What you type yourself is not judged: it goes, unless you send it as Local. Paid cloud answers stay off |
| [Her Claude route](claude-subscription-route.md) has no tools and remembers nothing | **Stays.** She reads files with NERV's own read-only tools, and NERV gives her the order's state each time |
| That route refuses at 90% of the limit, and nothing answers instead | It still refuses. The order waits and says until when; you can choose this Mac's model for the answer |
| Each job started from chat is a card | One card for all the jobs of an order, named on it, with an end |
| [No hand-over, no second window](coordinator-session.md) | No second coordinator, still. The note is for a terminal you open yourself |

**One risk stays:** the subscription is meant for "ordinary, individual usage". Your own orders on your own Mac are that as we read it; if Anthropic sees it otherwise, the route is switched off and she answers from this Mac or by paid use.

## Security review (F-192-T11, 2027-01-02)

**Verdict: not safe to build as first written; safe with these conditions.** Claude keeps no tool of its own and NERV's gate stays. Each condition is an acceptance line of the step that builds it; the detail is there.

| About | Condition | Built in |
|---|---|---|
| What may be sent | The subscription has a list of its own, so a yes for it never opens the paid cloud. An earlier message goes only when NERV knows what its answer was made from. You can see what each answer sent. Only you open a kind, in Telegram; closing is always possible. A secret that looks like ordinary words is not recognised | F-192-T13 |
| Private projects | Closed until you name each one. After an order has read one, work in another project needs a new card that names both | F-192-T13, T12 |
| One card for many jobs | It fixes the jobs, their exact text, the total and an end. NERV starts them from that list, never the model. Your yes is a tap in Telegram. Stop also ends the jobs that run | F-192-T12 |
| A file that gives orders | After a project's text, whatever Misato proposes waits for you, and so does every tool that would send something away from this Mac. The words of pull requests and job results count the same | F-192-T13, T12 |
| Back from a terminal | It can only add a report to its own order. "Done" is a claim until NERV has checked it; a decision is a question until you confirm it | F-192-T14, T15 |
| The rescue without NERV | NERV's gate, guard and record do not work there, and its page says so first | F-192-T16 |

**Order of work:** F-192-T12 and T13 now wait for your answer. T12 also waits for T13, because an order sends its state to Claude and T13 builds what decides what may be sent. T14 to T16 come after them.

**Who read it:** a first reader (Claude Opus 5.6, the author's model in a fresh context, not its session) wrote the findings and the answers. An independent reader, who wrote neither (the same model, in a context of its own), read it twice, at 3774ec17 and a225ae07: sound with changes; all changes asked for are in.

## Your answer

1. **What may Claude see?** May your conversation with Misato, the text of your projects, and the state of your orders, steps and jobs go to Claude through your subscription? What NERV read from home, health, mail or another base never goes, and known keys are hidden; what you type yourself goes as it is, unless you send it as Local. What was sent cannot be taken back. How long Anthropic keeps it, and whether it trains on it, depends on your Claude account's settings: [check them first](https://claude.ai/settings/data-privacy-controls). On 2027-01-02 [Anthropic's page](https://code.claude.com/docs/en/data-usage) says 30 days with training off, 5 years with it on. **Recommended: yes**, with training off, and each private project closed until you name it.
2. **Does one yes cover a whole order?** You would tap once in Telegram for all the jobs named on an order's card. That yes starts those jobs and lets them open their pull requests, which everybody can read if the project is public; a change to protected files still asks you first. You can stop the order at any time, and its running jobs stop too. It never covers a merge, a release, an install, a setting or a deletion. **Recommended: yes, for 24 hours at most**; then she asks again for what has not started.
3. **Who does a step that changes several projects?** You said Misato takes these. Either she gets a Claude session that can change files itself, or she splits the step into one guarded job for each project. **Recommended: split it.** A session that can change files was not checked here and needs a review of its own. What cannot be split waits for you.

`Misato daily: yes` takes the three recommendations; or say what to change, by number. Nothing is built before your answer. The steps are F-192-T10 to T16.
