# Misato answers through the owner's Claude subscription (F-154-T08)

Status: **agreed** by the owner (chat, 2026-12-28), built off by default. Local stays the default; the Claude API route
stays as it is.

> Proposed on 2026-12-30, not decided: on this route also the conversation and the text of the projects may be sent; no tool of its own and `/clear` stay ([Misato for the daily work](misato-daily-work.md), F-192-T10).

## What was asked

A third way for Misato to answer: the subscription the owner already pays, with no API credit. "cant keep it living?": the
program stays running between questions, so a question does not wait for its start.

## What NERV does

- It runs the **unmodified `claude` program** of this computer, which the owner signed in to. NERV never reads, stores or
  passes the sign-in, and never calls the Messages API with it.
- Its environment is an **allow-list** (`PATH`, `HOME`, `USER`, language, temporary folder), so no `ANTHROPIC_API_KEY`, no token
  and no other provider's setting reaches it. Its settings files are not loaded, so no key helper runs.
- It only writes the plan that Misato's model step writes today. NERV's tools, gate, approvals and ledger are unchanged.
- **None of Claude Code's own tools:** no built-in tool, MCP server, hook, skill or project file; the working folder is an empty
  one of NERV's.
- **Checked, not assumed.** Before a word of the owner is sent, NERV sends `/clear`, which asks no model. The program answers with
  what it has: its tools, MCP servers and where its key comes from. If there is a tool, a server, a hook or an API key, it is
  stopped and the question is refused.

## One process, no memory of its own

Each planning step of Misato is complete in itself: NERV's rules, the tools on offer, what of the conversation and memory
may be sent, and the request. So the program needs no memory, and `/clear` empties its conversation after every step. The
process stays, the text does not: nothing leaks from one conversation to another, and the context cannot grow. If the
clearing is not confirmed the process is ended, and the next question starts a new one.

There is one process at most. It ends after 15 minutes without a question, when a setting changes and with NERV's service.
After a crash it is started once more for the same question; then the owner reads a plain message.

## Limits

- Mac and Linux only. On Windows the page, a question that names it and `nerv models` say that it is not available there; a
  local model and the Claude API work as elsewhere. It was not tried with the real program there, and from reading the code it
  would not work: the names by which the program finds its sign-in on Windows (`USERPROFILE`, `APPDATA`) are not passed to it,
  its npm start file (`claude.cmd`) does not start without a shell, and the end of the program would not reach what it started.
- The same rule as the queues: while the subscription's window is held (90%, `src/window-hold.ts`) the question is refused.
  At the provider's own limit too. The answer says so and when it renews; **no other route answers instead.**
- The categories of the cloud route (F-156) count here too: it is Anthropic's cloud either way. The euro limit does not: no
  euro is spent. The calls are stored under their own route name.
- Before a question, at most once a minute, NERV asks the program for its limits, which asks no model. Five hours at 90%, or a
  used-up week (of all models, or of the model asked), refuses the question before it is sent. The program's kit calls this
  request experimental: when no answer comes in 3 seconds, the question goes.
- The program's traffic beside the question (telemetry, error reports, updates, feedback) is off by one switch for each. The one
  switch for all of it also hides the plan's limits, as the last trial question showed.
- Paid extra use ("usage credits") is not wanted, and the program has no option against it: the owner turns it off on
  claude.ai. At the program's first sign of it NERV stops that question and asks nothing more until the window renews. What
  was used up to then can still cost. Paid extra use can begin with a question that starts just under the limit. Only turning
  usage credits off on claude.ai excludes it. The page says these last two sentences beside Turn on.
- The time of a question counts from when it was asked: one that waited too long behind another is not sent.
- It is for the owner of this base only, never for another person or base. Text that came from another base does not go to it:
  a question from there is refused, and what other bases asked or answered is left out of the nightly summary and of the earlier
  messages. A summary in Misato's memory may hold such text without a mark, so none goes there, whatever is allowed. A fact in
  memory goes only when the owner allows it: the owner confirmed each one.

## The trial (2026-12-28)

Four short, invented questions to the real program (2.1.358, on the owner's Mac) through NERV's own runner, with a prompt of
about 7,800 characters. Few runs: an indication, not a benchmark.

| | Haiku 5.5 | Opus 5.6 |
| --- | --- | --- |
| Start of the program until it is ready | 0.2–0.7 s | 0.2–0.7 s |
| First word, first question | 2.3 s | 1.4 s |
| First word, next question | 1.8 s | 1.4 s |
| Whole answer | 2.3–2.4 s | 1.6–2.3 s |

- Memory while it waits: 135–145 MB before a question, 156–160 MB after one. Clearing takes 8–19 ms.
- The program reported no tool, no MCP server and no API key. The second question knew nothing of the first, a file named
  with `@` was not attached, and the working folder stayed empty.
- Keeping it alive saves the start, 0.2–0.7 s a question, for about 160 MB. The model's own time is the rest.

One more question, in the evening of the same day, through the joined code (2.1.358, Haiku 5.5): the program still reported no
tool, no MCP server and no API key, and answered in 1.5 s in all. It told its limits in 0.4 s, before the question. Before that,
with the one switch against all other traffic, it had answered the request for its limits with nothing, so the check above could
refuse nothing; that is repaired, with a stand-in that does the same.

## Terms

[Claude Code's legal page](https://code.claude.com/docs/en/legal-and-compliance), read 2026-12-28: a person may sign in to the
unmodified program with their own subscription; products must not offer that sign-in or send other people's requests through
it, and developers who build products "should use API key authentication". The advertised limits assume "ordinary, individual
usage". So this route is for the owner's own questions on their own computer, off for everybody who installs NERV, and it is
not to be offered as a feature for others. Whether it fits the terms is the owner's to decide; if they change, the switch goes.

## Not chosen

- **Starting the program for each question:** it adds the start to every step.
- **One growing session per conversation:** each step repeats NERV's rules and what came before, so the text would be there
  several times, and a category that the owner denies later would still be in it.
- **`--bare`:** it never uses the subscription's sign-in.

## Reconsider when

The terms or the program's options change, or the trial's numbers below no longer hold.
