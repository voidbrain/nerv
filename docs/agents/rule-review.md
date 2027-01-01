# Rule review

Read before you measure friction or consolidate rules.

## What stands behind a rule

`check:rules` fails when a list item of AGENTS.md or of `docs/agents/areas/*.md` has no answer. No setting switches this on or off.

- **A new or reworded rule** gets its answer in `docs/rules-enforced.json` in the same PR; `node tools/check-rules.mjs --write` adds the entries to fill in, `--list` every rule with its answer. The harness's own rules are answered in `tools/rules-enforced.json`, a copied file; a project's entry for the same rule goes first. A harness rule in the project's own words (its library's name) keeps the harness's answer: the same entry with `"like": "<the harness's id>"`.
  - `{ "by": "check", "check": "check:names", "proof": "test/names.test.mjs" }`: what refuses a breach, and the test that breaks the rule and sees the refusal. CI must run both.
  - `{ "by": "judgement", "who": "the independent reviewer" }`: only when no machine can decide it.
  - `{ "by": "open", "step": "F-001-T02" }`: nothing yet, and the open step that will answer. `open` at the top of the file is how many there may be: it only goes down.
  - `{ "by": "text", "why": "a link" }`: not a rule.
- **A check that is off** (a setting, or a `check:` script that CI never runs) is switched on, or `"off"` in `.harness.json` gives its `reason` and the open `step` that switches it on, or who `decided` that it stays off. A finished step with the check off fails.
- **A harness rule that a project drops** needs its reason in `"without"` (`docs/rules-enforced.json`); a line of the safety block can never go.
- **A copied file changed in a project** fails; change it in the harness, or name it in `forked` with `why`.
- **A repair** closes the way back: its test is named by the step, and when the same mistake is possible elsewhere, the check that refuses it everywhere is part of the repair.

## What stands behind an instruction

`check:rules` fails too when a paragraph, list item or table row of a procedure page (`docs/BACKLOG-RULES.md`, `docs/backlog/`, `docs/agents/`) has no answer. The harness answers its own pages in `tools/rules-enforced.json`; a project answers what it adds or rewords under `"procedures"` in `docs/rules-enforced.json`; `--write` adds the entries to fill in.

- `{ "by": "check", "check": "tools/check-names.mjs" }`: the tool that refuses a breach. For a part, add `"rest"` ("whether …") and `"who"` judges it. A project never weakens a harness check.
- `{ "by": "judgement", "who": "the reviewer of the pull request" }`: a named role decides.
- `{ "by": "text", "why": "it explains a word" }`: not an instruction.
- An instruction that nobody checks or judges is removed. `{ "by": "open", "why": "…" }` is counted by `openProcedures`, which only goes down. Over a harness check that does not run here yet it names the open `"step"`, and the number rises.

`tools/check-instructions.mjs` holds most of these checks; `--write` counts once what breaks a new one, or lowers (`docs/instruction-counts.json`).

Generated pages and the upgrade notes of a release are not read.

## Measure actual friction

Measurement is local, not background telemetry. Adoption/reconciliation starts with `node tools/friction.mjs start --operation=reconciliation` and ends with `node tools/friction.mjs finish` plus any observed counters. The tool takes the elapsed time, waits included. Start refuses to overwrite a running session; finish refuses a supplied duration. With `maintenance.requireMeasurement` (off by default) a review needs a recent measurement. `record` is for observed historical durations, never guessed ones. Time an adoption or reconciliation from reading its applicable rules through validation, with pauses/excluded work stated in the owning record. Record only observed duration and counters:

```bash
node tools/friction.mjs record --operation=reconciliation --duration-ms=120000 --conflicts=1 --unnecessary-prompts=0 --repeated-context-loads=2
node tools/friction.mjs report
```

The numbers are examples, not a baseline. Counters are observed; an omitted one is unknown, never zero. A conflict is a file requiring manual resolution; count an unnecessary prompt only after reviewing why existing authorization sufficed, and a repeated context load only when unchanged material was reread without need: a deliberate rule refresh is no waste. Use consistent start/end boundaries and note unusual task scope in the owning backlog evidence, not in the numeric log.

`.harness/friction.jsonl` is append-only local data, ignored by default. It lives in the primary checkout, so samples recorded in any worktree are shared and survive its removal; a running `start` session stays in its own worktree. A project below its repository's top level, a submodule and a worktree of a bare repository keep the log under their own root. It contains operation, timestamp, observed duration and optional counts only; no prompt/source text, identity or credentials. Report sample counts, missing values and medians separately for adoption/reconciliation. Do not compare incomparable scopes, turn estimates into observations, infer token usage from reads, or claim a productivity gain from one sample. Share aggregates deliberately, never upload automatically. A summary is diagnostic evidence, not a CI gate or completion score. What the log measures is the time an adoption or reconciliation takes: it is no evidence for slips or for a rule's cost.

## Work a check refused that was right

Write it down: `npm run new -- refused --check <name> --rule <id or words> --why "<why the work was right>"` makes `docs/work/refused/<day>-….json`, without the refused text or a path outside the repository. When the same check refuses by the same rule again, the command names the file to bring to the harness, where it is a finding.

## Periodic rule consolidation

At an audit and after a repeated procedural conflict or significant workflow change, review the affected rule set for duplicates, contradictions, obsolete assumptions and unnecessary repeated reading. The authoritative owner remains AGENTS, BACKLOG-RULES, APPLY or the appropriate area/style guide.

For each proposed consolidation record old locations, the requirement they enforce, new owner/location, preserved exceptions, why the text is redundant/obsolete, and the check establishing no requirement was lost. Replace duplicate normative text with a short pointer where useful. Explicitly preserve applicable rules from session start. Update every affected summary, template/adapted copy and test in the same change; generic changes release upstream before projects adopt them. If deletion changes behavior, treat it as a policy change with its own acceptance, not editorial cleanup.

## Periodic token review

Run when `reviews.token.days` triggers (or on demand) and write `docs/reviews/token/<YYYY-MM-DD>.md`. Inputs: `node tools/work-usage.mjs report --summary` (filter the full report by `--item` or `--task`) and `rule-load` measurements. Scan outside practice via generic web-search queries (no project names, data, code or usage figures) and record an `adopt` / `adapt` / `reject` table with reasons and sources. Rule changes still go through rule review; never edit rules unattended.
