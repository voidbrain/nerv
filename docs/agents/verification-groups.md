# Verification: the groups level

Optional scoped verification, for a project whose CI is long: it opts in with `verification.groups` in `.harness.json` (no `level`, or `"level": "groups"`). Without it every check stays required on a change that is not records only ([the records level](verification.md)). The project owns its test groups and risk paths; this guide owns the selection procedure.

Run `node tools/verification.mjs` before implementation and reconcile its plan after the final change. It prints one line (mode, affected groups, changed-file count, full-run evidence, reasons); `--verbose` prints the whole JSON plan. The planner reads the diff against `origin/main`, including tracked working changes and untracked files. On a push (`GITHUB_EVENT_NAME=push`, without `--base`) whose `HEAD` is already in `origin/main`, the changed files are read against the push's previous commit (`before` in the event payload): the groups the merged change touches run, and a previous commit that is missing, all zeros or unreadable requests full checks. The merged PRs since the full run are still counted up to `HEAD`. A push to another branch keeps the diff against `origin/main`. `--base=REF` selects another reviewed base; `--full` explicitly requests the complete deterministic suite. `--github-output` writes booleans and selected group IDs for CI. Planning never launches tests, models or workflows.

Default freshness limits are seven days or ten merged PRs since the last successful full run whose tested revision reached the default branch, whichever comes first. The budget counts first-parent integration commits: each merge or squash PR counts once, and direct commits conservatively consume the budget too. Missing, partial, failed, skipped, future-dated, unmerged or unavailable evidence does not reset freshness. A successful PR run counts only when its exact tested head was merged into the default branch; missing run-to-PR links are resolved through the tested commit’s associated PRs. Main-branch scheduled/manual runs can count directly. The configured full marker job succeeds only after every configured full-suite job passes; never create it on a partial run. Unknown history requests full checks.

## Project settings

```json
{
  "verification": {
    "enabled": true,
    "workflow": "ci.yml",
    "fullJob": "full-suite",
    "days": 7,
    "prs": 10,
    "historyLimit": 30,
    "risk": ["package*.json", "security/**", "shared/**"],
    "sources": ["src/**", "test/**", "web/**"],
    "documentation": ["docs/**", "README.md"],
    "groups": [
      {"id": "backend", "paths": ["src/reminders.ts", "test/reminders.test.ts"]},
      {"id": "browser", "paths": ["web/**"]}
    ]
  }
}
```

Patterns support `*` within a directory and `**` across directories (`**/x.md` also matches `x.md` in the top folder, so a documentation or group list with `**/` also covers top-level files: a top-level `README.md` is scoped where it used to run everything). A mapped change selects every affected group; unmapped changes request full checks. Source paths cannot hide behind a documentation pattern. Policy, planner and workflow changes always request full checks. Add shared contracts, authentication, persistence, execution gates, migrations and dependencies to project risk paths. The example is a shape, not a complete dependency map.

Fast applicable static/security/harness checks and affected regressions still run. Tests across changed joins, named backlog acceptance, independent review, privacy and green-merge requirements remain binding. A plan never turns a required human/device check into an automated pass. Inspect transitive dependencies and the impact map; widen selection when a group cannot establish the changed contract. This optional selection procedure replaces blanket repetition only in explicitly adopted projects. Existing projects need not migrate.

Run the complete deterministic suite for an explicit request, risky or unmapped changes, expired freshness or a gap in confidence. Do not repeat the same successful broad local run at an unchanged revision merely because CI will repeat it. Use a targeted rerun after a narrow fix and let the required CI validate the final revision; record scope honestly. No percent coverage target, deadline or stale evidence can waive a failing check. Coverage enforcement, if enabled, still needs its required comparable metrics; configure that group to run when necessary.

Run local test suites and verification commands with an explicit bounded timeout based on their expected runtime plus a safe margin (for example `--test-timeout=<ms>` on `node --test`) so unclosed event-loop handles or stalled subprocesses fail fast instead of hanging indefinitely.

Repeated stress campaigns, real-model evaluations, costly external/device checks and distribution builds are separate scopes. Run them on request, for a concrete changed risk or when a record explicitly requires them. Their time, model/token budgets and acceptance are separate from deterministic-suite freshness. They do not run merely because the full-suite timer expired. Avoid repeat agent reviews unless the changed scope or a binding review requirement calls for one.

## CI integration

Use one pull-request workflow instead of duplicate push and PR executions for the same head. Add a manual full-suite trigger and a weekly main-branch scheduled check; a schedule evaluates freshness even without a new PR. Run the planner with full git history and authenticated read access to Actions metadata (`gh` and `GH_TOKEN`; workflow `actions: read`, plus `contents: read`). Use existing reviewed action pins, no external credential and no `pull_request_target`. Failed metadata lookup requests full work.

Keep required job names stable. Each job runs its applicable selected work or reports an explicit scoped skip. A separate `full-suite` marker job is skipped on partial plans and succeeds only when all full-suite dependencies succeeded. An `always()` marker must explicitly reject failed, cancelled or skipped dependencies; an empty successful marker is not full evidence. Keep full/targeted selection and reasons visible in job summaries. Concurrency cancellation may stop superseded runs, never the newest head's required checks. Do not change branch protection or required-check settings without owner approval.

GitHub history lookup is bounded by `historyLimit` successful workflow runs. If the verified marker is beyond that bound, run full rather than guessing. This check does not install an agent, execute while no host is running or alter a backlog's priorities. Evidence remains scoped to its tested revision and environment.

## Another day

A test that depends on the clock or the machine passes for weeks and fails on the day a merge needs it. `.github/workflows/other-day.yml` runs the unit tests once a week (Monday, 04:00 UTC; also by hand) with `node tools/other-day.mjs`: the clock of the test process runs 1 to 180 days and 0 to 23 hours ahead, `TZ` is a zone far from UTC (such as Pacific/Kiritimati or Asia/Kolkata), and `HOME` is an empty folder. The plan is the same all week and another next week, so a rerun repeats it; `--days=`, `--hours=` and `--tz=` set one by hand to repeat a finding.

The command is `otherDay.command` in `.harness.json` (set it for another runner), or `npm test`. `otherDay.setup`, one command, runs first on the ordinary clock; its failure reads "Setup failed". The tests' home folder is empty: install in the project, `"setup": "pip install --target vendor -r requirements.lock"`. A failure is a finding: the output names the plan and ends with the failing tests. It is no required check and gates no merge. Make the test independent of the day, the zone and the home folder (a fixed clock, a given date, a folder made for the test), or record why it needs one. A sandbox cannot run a workflow on GitHub: the session that lands the workflow reads the first weekly run and records what it found.
