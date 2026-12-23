# Selecting verification work

The verification planner has two levels, set in `verification` in `.harness.json`: **records**, on in every new and reconciled project, and **groups**, chosen by a project whose CI is long: [the groups level](verification-groups.md). A project that keeps it off says why in `verification.reason`; `check:freshness` names one off without a reason, or on with no workflow that runs it.

## The records level

```json
{
  "verification": {
    "enabled": true,
    "level": "records",
    "records": ["docs/work/**", "docs/archive/**", "docs/audits/**", "docs/BACKLOG.md"]
  }
}
```

A pull request that changes only records skips the heavy CI steps (tests, builds, browsers); any other change runs everything. It changes CI only: where a rule says "with scoped verification enabled", it means [the groups level](verification-groups.md).

- **What is a record**: a path in `records` (under `docs/`; the four above when unset) that is not in `notRecords`, and a plain `.md` or `.json` file: never a script, a test, an image, a link, or a file that a tracked link reaches. Rule files and the style guide are never records, whatever the project lists.
- **Always everything**: a merge train (`train/*`), any run that is not a pull request (one exception: [main](verification-main.md)), an empty or unreadable change, and a plan that fails. The change is the whole difference from the merge base with `origin/main`; a rename counts both paths.
- **What reads `docs/`**: tests, and also builds, generated pages and their checks. Read each one; a search for the path is not enough (a test may copy or archive the whole repository). List what it reads in `notRecords`, give it a fixture, or run it on every pull request: a records change that breaks one must turn its own pull request red.
- **CI**: the job that checks out with `fetch-depth: 0` has a step `plan`, before any step that writes a file, with `continue-on-error: true`. The workflow runs it on ordinary pull requests only, and it runs `origin/main`'s copy of the planner: the change under test never decides whether its own tests run. Copy the step from the template's workflow as it is. Each heavy step takes `if: steps.plan.outputs.records_only != 'true'`; a job that `needs` this one reads it as `needs.<job>.outputs.records_only`. Put the condition on steps, never on a job, so every required check still reports under its own name. The checks that read records never take it. The job summary says what ran and why.
