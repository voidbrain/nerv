# Coding pilots

Plan, 2026-12-29. Built so far: the tools per step (F-258-T05) and the list of pilots in the settings (F-193-T15, `codingPilots` in `config.json`, `src/coding-pilots.ts`); no queue uses a pilot yet. The rights are enforced for a job that is started with a pilot (F-193-T19); the right to the web gives nothing yet, because no job has the web.

Owner, 2026-12-29: "more coding pilots with different rights (and models? local / claude) so they are picked in coding page and everywhere for coding?" and "eva machine should show them working ?"

## Now

A queue or a job is started with a program (Claude, Claude on the API credit, Codex, Antigravity, a local model) and a model. Every job has the same rights. The one coding pilot, Coder, is a prototype on a local model, and no queue runs through it. The Eva cages show only the jobs NERV runs in its own Eva machines, not the coding jobs of the queues.

## Then

One list of coding pilots, kept in NERV's settings beside the other pilots. Each has a name, a program with its model and effort, its rights, and the kinds of step it takes.

| Pilot | Takes | Rights | Starts with |
| --- | --- | --- | --- |
| Scout | finding and explaining, no change | read, search, web | a local model, or Haiku |
| Fixer | small repairs, texts, records | read, change, run the project's commands | Codex or a local model |
| Builder | ordinary steps | as Fixer | Claude Sonnet |
| Interface | pages and components | as Builder, and Bricks' catalogue is read first | Claude Sonnet |
| Architect | large steps and plans | as Builder, the search helper and the web | Claude Opus |
| Reviewer | reading another pilot's work | read, search, run tests; it changes nothing | another model than the one that built it |

## Rules

- A pilot can only narrow what a job may do. The sandbox, the command list, the owner's cards and "NERV opens the pull request" hold for each of them, whatever its settings say.
- The rights are enforced by the program's own switches and by NERV's check before each call, not by words in the prompt.
- The right to run tests covers the tests and test scripts the job began with, not what the pilot wrote since; they run on the source as it is now.
- A program that cannot keep a right (Codex and OpenCode have no tool list) is not offered for a pilot that needs it.
- NERV proposes the pilot from the step (its size, its files, what it may do) and says why; the owner changes it with one choice, for a step, a queue or a project.
- A local model takes a kind of step only after it passed that kind (F-126-T13, F-126-T14). When it fails, the step goes back to the queue with the reason; it never moves to a paid model by itself.
- The builder never reviews its own work: Reviewer is another pilot and another model.
- One list for every place: + Queue, a queue's menu, a step's Start, the Git and terminal windows, Misato and the command line read the same one.

## The cages

A cage for each coding job that runs, beside NERV's own: the pilot, the step, the project, the model, how long and how many tokens so far; waiting, stopped and finished look different. It is the same reading as the lanes (F-276-T02), so the two can never disagree. The plain look shows the same in words.
