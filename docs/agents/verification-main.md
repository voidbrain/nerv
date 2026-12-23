# Main after a full run

Read before you change how CI on `main` skips steps. Part of [selecting verification work](verification.md).

A push to `main` skips the same heavy steps when its exact tree already passed all of them (F-165). `tools/passed-tree.mjs` decides it, as step `tree` after `plan`, on pushes only, with `continue-on-error: true` and `GH_TOKEN`. The step runs the copy `main` had before the merge (`git show HEAD^1:…`), so a change to the tool never skips its own tests, and the merge that adds the tool runs everything. Each heavy step adds `&& steps.tree.outputs.tree_passed != 'true'` to its `if`, and a job that others need publishes this output too.

The owner allowed it for every project on 2026-12-22: only when `main` is identical to what the pull request or train just tested in full; any doubt runs everything.

- **All of these must hold**: the push is a merge with exactly the tree of the merged head; the `main` it landed on is an ancestor of that head, so the run tested this tree and no other; a green pull request run of the same workflow and repository on that head ran every job and every heavy step, none skipped.
- **Otherwise everything runs**: a direct push, a squash, a tag, a manual run, a `main` that moved on, a records-only, partial, cancelled or fork run, no answer, or an error. A records-only pull request landed alone is therefore followed by one full run on `main`.
- **A green step does not say how much it ran.** Name the job that passes only after every part ran as `verification.fullJob`; that job must then have passed in the run. Without it, nothing is skipped when `verification.level` is not `records`, or the workflow has a matrix, calls another workflow, gives a job or heavy step another step's or job's output (such as selected groups), or names the event or its branches (`github.event_name`, `github.base_ref`, `github.head_ref`, `github.ref`) in a heavy step or an `env` above it. The tool cannot see a selection made inside a script or a local action (`uses: ./…`), or through `GITHUB_ENV`: name the full job there too.
- **Never on a step whose result `main` uses later**: a build before a deploy, or a file another step or job reads or uploads. It would be missing on `main`; leave the condition off that step.
- **Heavy steps are read from the workflow**: those whose `if` names `tree_passed`. Write it on one line, on a step with a plain name; anything else runs everything.
- The workflow's `pull_request` trigger names only `main`, as the shipped ones do: a run against another base would test another tree. A private repository's token may not read its runs with `contents: read` alone; then everything runs.
