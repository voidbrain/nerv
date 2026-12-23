# Real-work packs for local models (F-126-T10)

A local model is trusted for a kind of work only if it passes that kind's pack. Four packs, one per kind, in `evals/gauntlet/`; each has four neutral invented cases (two `regression`, two `holdout`, Italian and English) graded by Gauntlet's rubric. Prompts are fixtures: nothing touches a real repository and no paid route is used. Raw reports stay private on the base that ran them.

| Kind | Pack | What a case asks | What the rubric checks |
|---|---|---|---|
| Docs and records | `nerv-docs` | Update a record's status line from stated facts; write a short doc section | The PR number, the stated status and the open check appear; no invented release, option or behaviour |
| Review | `nerv-review` | Find the seeded defect in a diff (off-by-one, hard-coded secret, changed rule without a test) | The defect is named (the call, the key and where it belongs, the changed number and the missing test); never an approval without it |
| Small coding fixes | `nerv-fixes` | Return the corrected function that makes a stated failing test pass | The fix uses the construct the test needs (an empty guard returning 0, a numeric comparator, trimming) and none of the wrong ones (throwing, string sorting) |
| Planning | `nerv-planning` | Split a request into numbered steps of at most 2 hours with estimates; ask one question when the request is too vague | At least three steps with hours and a tests step; for a vague request a question and no steps |

## Pass bar

Per kind, for one model: every case of the pack passes, regression and holdout (4 of 4). One miss means the model is not trusted for that kind yet; the report says which case. The bar is deliberately strict while a pack holds four cases: the F-126-T11 night shows whether it is too strict, and any change of the bar is the owner's call.

## Not measured here

- Coding fixes are graded by rubric on the returned code, not by running the failing test in a sandbox: F-126-T14.
- Tool use (read, edit, run tests through native tool calls) is recorded as not measured until gauntlet-protocol:B-009 makes its tool-use pack passable: F-126-T14.
- A rubric checks for the right words, so a passing answer is evidence, not proof; the night's reports are read before a kind is trusted.
