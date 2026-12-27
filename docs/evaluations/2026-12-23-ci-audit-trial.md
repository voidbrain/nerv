# ci-audit on NERV: what makes the checks slow, and whether to keep the skill, 2026-12-23

## Question

Which CI jobs cost the most runner time and waiting, what is worth fixing, and is the ci-audit skill worth keeping?

## Setup

The skill's SKILL.md, two reference pages, script (201 lines, standard library only) and licence (MIT) were read in full at makerskills d1ca17e61d017b2c68570e7b5261546efcda88d2, version 0.1.0, before any run. Only its measuring commands schedules and jobs --runs 300 ran, from a scratch copy, behind a stand-in for gh that refuses anything but reads of voidbrain/nerv and logs each call (about 310). Data: the last 298 runs, 2026-12-23 06:48 to 18:35 UTC, 7,096 runner minutes. The kept answers were then ranked again without the jobs that never got a runner. Its steps 6 and 7 (issues, branches, merges) were not used and nothing is installed.

## Results

| Rank | Finding | Runner minutes or wait | What to do |
|---|---|---|---|
| 1 | Most pull requests run everything: 67 of 98 PR runs whose plan log was readable, and the merge train then runs everything again | 5,153 min, 73% of all: Windows 1,962, browser 1,498, unit tests 1,381 | A decision, see below. Mapping more files to groups would not help: only 4 of the 67 runs had a single risky or unmapped file as their reason |
| 2 | Gate jobs that work for a few seconds each wait for a runner of their own, tests first and validate after it | A green full PR waits 14.3 min (median, 41.7 at p90) after its last real job, a train 3.4 min | B-486-T03: one gate job fewer in the row |
| 3 | Pull request runs cancelled by a newer push | 1,237 min, 17%, in 41 runs | Nothing to build: push once. The second push that only names the PR costs 4 min in all |
| 4 | CodeQL on every PR, train and push to main | 493 min, 7% | Leave: it is a security check |
| 5 | npm ci, 21 to 25 s a job, and npm run build | 161 and 118 min, 4% together | Leave: a node_modules cache would save little and add a risk |
| 6 | The macOS job got no runner in 7 of 14 runs, so main shows red | No runner minutes | Known (B-272). No scheduled workflow failed every time: of the last ten, native failed twice, maintenance never |

## Reading

**Why it is slow.** Jobs wait; single jobs are not slow. A full green PR takes 98.6 minutes from start to mergeable (median, 28 runs), while its slowest job takes about 15. NERV ran 10 jobs at once on average and never more than 20. In 82% of the waits over two minutes fewer than 15 NERV jobs were running, and twelve other repositories of the account started 574 runs in the same hours, so they probably share one limit. The account's limit itself was not looked up.

**Decision for finding 1, not taken here.** The full runs on PRs do catch things: 28 of the 67 had a real failure. In 5 only Windows failed, in 5 only the browser groups.

- **A.** Keep it as it is.
- **B.** Windows runs only in the train. It saves up to 1,962 minutes (28%); a failure only Windows shows then stops a train of several PRs.
- **C.** PRs run only the affected tests, the train everything. It saves the most, and more failures are found only in the train.

**The skill is dropped, not installed.**

- It ranks by billed minutes, which cost nothing on a public repository.
- It counts jobs cancelled while they waited as work: 9,490 minutes instead of 7,096, with one job at 71 minutes that never started.
- It gives averages, where the median and p90 are needed, and does not say why a run was full.
- Its order of work is good, and is worth keeping in one line: scheduled runs that always fail first, then waiting, setup and run time per job, and no claim from one run.

**Limits.** One busy day, so no monthly figures. Reruns show only their last attempt. 3 of 101 plan logs could not be read. The savings are upper limits, not measured. actionlint is not installed and was not run.

## Sources

- https://github.com/coreyhaines31/makerskills/tree/d1ca17e61d017b2c68570e7b5261546efcda88d2/skills/ci-audit
- SHA-256 of ci_audit.py: 0ac2fdcaa2e98d6c2c03fbc672350eeba16124b6e1c23a355712405e175f7dd7
- GitHub Actions API, runs and jobs of voidbrain/nerv, read 2026-12-23
- Checked against the OWASP list in docs/agents/skills-discovery.md: AST01, AST02 (no packages), AST03 (reads with the gh sign-in), AST05 (no outside instructions fetched), AST06 (run behind the stand-in), AST07 (pinned commit), AST08 (every file read), AST09 (this page). AST04 and AST10 not checked: nothing is installed in a client
