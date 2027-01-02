// What a coordinating agent tells a sub-agent: `new.mjs brief` writes these lines. Copied from the project harness
// `core/tools/`.
// The standard rules a coordinating agent pastes into a sub-agent's prompt (F-119-T04). Every line is a requirement
// of AGENTS.md or parallel work; checkBrief names a missing one.
export const BRIEF_RULES = [
  'Work in your own git worktree created from origin/main after `git fetch`; never edit the primary checkout.',
  'Install with `npm ci --prefer-offline`; never symlink node_modules. Run a test suite, a build or a browser run as `node tools/heavy.mjs -- <command>`, one at a time on this machine; locally only the tests your change touches, the whole suite is for CI.',
  // F-147-T01: idle installs in parallel worktrees filled a disk; each lane frees its own.
  "Once your work is committed and pushed, delete your worktree's installs and build output (node_modules, dist, .angular/cache and the like); remove the worktree itself once its branch is merged.",
  'Never touch live services or their install folders.',
  'Never print or commit secrets, tokens or personal data.',
  'A bug fix starts with a committed test that fails without the fix; never edit that test to pass.',
  'Open the PR against main and name it by its number in the records it touches; push that before the checks finish.',
  'Never merge with a failing or pending check, never force-push, never change repository settings.',
  'Poll slowly (GitHub API rate limit): at most every 5 minutes.',
  'Re-run a job cancelled for runner capacity once; any other failure is yours to read and fix.',
  'Stop every process you started (tests, watchers, servers, landers) before you end and before removing a worktree.',
];
export const LAND =
  'Land only when every check has passed: `node tools/merge-when-green.mjs <PR> --every 300`; then delete the branch and remove the worktree.';
export const READY =
  'Stop at ready: push, open the PR with its evidence and do not merge it; the lander merges it and removes your worktree when it is clean, so leave nothing uncommitted there and stop your processes in it. While it waits, do not update it from `main` or rerun its checks (beyond the one rerun of a job cancelled for runner capacity): the lander does both.';
export function checkBrief(text) {
  return [...BRIEF_RULES, [LAND, READY]]
    .filter((r) => (Array.isArray(r) ? !r.some((x) => text.includes(x)) : !text.includes(r)))
    .map((r) => 'missing rule: ' + (Array.isArray(r) ? 'land or stop at ready' : r));
}
