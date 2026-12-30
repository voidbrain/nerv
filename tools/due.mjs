// F-173-T26: the findings of check:freshness that somebody must act on now (docs/agents/session-start.md). Copied from
// the project harness `core/tools/`. They fail the check at the start of a session. On GitHub they stay a warning, for a
// pull request did not leave the branch or miss the release; `always` marks what only a change to the files can cause.
// `left` is what turned true without a change here, by what others left or merged or by the clock: it fails only in the
// primary checkout on the default branch, where a session starts and somebody can put it right. An agent in a worktree of
// its own did not cause it.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

/** `says`: words of the finding, as check-freshness.mjs writes it. */
export const DUE = [
  { says: 'commit(s) behind', left: true },
  { says: 'The backlog is behind', left: true },
  { says: 'names open step', left: true },
  { says: 'is named by no step or record', left: true },
  { says: 'failed CI: read it', left: true },
  { says: 'commit(s) with no PR found', left: true },
  { says: 'Merged branches are still on the remote', left: true },
  { says: 'Worktrees of merged or deleted branches', left: true },
  { says: 'README.md names version' },
  { says: 'README.md names project-harness' },
  { says: 'README.md links to files that' },
  { says: 'README.md is unchanged for', left: true },
  { says: 'No open record or step names', left: true },
  { says: 'has come (notBefore', left: true },
  { says: 'names a run interval but', always: true },
  { says: 'The verification planner is', always: true },
];
/** Which of these findings fail here. `linked`: a linked worktree, or a branch of somebody's work. */
export const due = (notes, env = process.env, { linked = false } = {}) =>
  notes.filter((n) =>
    DUE.some(({ says, always, left }) => n.includes(says) && (always || (!env.GITHUB_ACTIONS && !(left && linked)))),
  );

/** Whether GitHub runs this for a pull request or a push. The clock alone turns none of them red: what is overdue fails
 * where a session starts and in the daily run. */
export const byChange = (env = process.env) => /^(?:pull_request|push|merge_group)/.test(env.GITHUB_EVENT_NAME ?? '');

/** Whether this is no primary checkout on the default branch: a linked worktree, or somebody's work in progress. */
export const elsewhere = (git, branch) =>
  git('rev-parse', '--path-format=absolute', '--git-dir') !==
    git('rev-parse', '--path-format=absolute', '--git-common-dir') || git('branch', '--show-current') !== branch;

/** The open steps a merged pull request names, without those whose history says why; a landing (train) says nothing. */
export const unsettled = (steps, pr) =>
  steps
    .filter((t) => ['planned', 'ready'].includes(t.status))
    .filter((t) => !(Array.isArray(t.history) ? t.history : []).some((e) => String(e?.pr) === pr && !e.train))
    .map((t) => t.id);

/** The pending cases of an evaluation that no open record or step names. */
export function unnamed(root, cases) {
  const files = ['records', 'tasks', 'notes'].flatMap((kind) => {
    const dir = join(root, 'docs/work', kind);
    return existsSync(dir)
      ? readdirSync(dir, { recursive: true })
          .filter((f) => /\.(?:md|json)$/.test(f))
          .map((f) => readFileSync(join(dir, f), 'utf8'))
          .filter((text) => !/"status": *"(?:closed|verified)"/i.test(text))
      : [];
  });
  const said = new Set(files.flatMap((text) => text.split(/[^\w./:@#-]+/)).map((w) => w.replace(/[.:]+$/, '')));
  return cases.filter((c) => !said.has(c) && (!/\s/.test(c) || !files.some((text) => text.includes(c))));
}
