// F-105: a pull request names itself in the backlog before it merges, so the ledger never falls behind main.
// B-370: and no implemented step is left naming no PR, on every run.
// Reads the PR number from the GitHub event (or --pr N) and looks for it in the record sources (their note fragments
// included, harness 14.6.0), the task files' `prs` and `history` entries and the reconciliation log on the branch. Skips runs with no
// PR and bot-authored PRs.
// Harness 18.1.0 (F-173-T26): and it says what its change asks for: where it goes, the kind of a rule change, a review.
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Where a PR may name itself: a record, its note fragments, a task's `prs` entry, or a reconciliation log entry. */
export const PLACES = [
  'docs/work/records/*.md',
  'docs/work/notes/<ID>/*.md',
  'docs/work/tasks/*.json (prs, history)',
  'docs/archive/reconciliation-<year>.md',
];

const files = (dir, pattern) =>
  existsSync(dir)
    ? readdirSync(dir)
        .filter((name) => pattern.test(name))
        .map((name) => join(dir, name))
    : [];

/** B-189-T03 (harness 14.6.0): the note fragments folder, beside workItems.records. */
function notesFolder(root) {
  let records = 'docs/work/records';
  try {
    records = JSON.parse(readFileSync(join(root, '.harness.json'), 'utf8')).workItems?.records ?? records;
  } catch {
    /* no stamp: the default folders */
  }
  return join(root, records, '..', 'notes');
}

/**
 * The files on the branch that name PR `pr`: `#N` or `/pull/N` in Markdown or a record's JSON (F-190-T01: a
 * JSON-and-prose record, harness 12.4.0), `"pr": N` (or a `"train": N` in its history) in a task file.
 */
export function findPrReferences(root, pr) {
  if (!Number.isInteger(pr) || pr < 1) throw new Error(`Invalid PR number: ${pr}`);
  const inText = new RegExp(`(?:#|/pull/)${pr}(?![0-9])`);
  const found = [];
  for (const path of [
    ...files(join(root, 'docs/work/records'), /\.(?:md|json)$/),
    // B-189-T03: a record's note fragments, in the notes folder beside workItems.records
    ...files(notesFolder(root), /^[BF]-\d{3,}$/).flatMap((dir) => files(dir, /\.md$/)),
    ...files(join(root, 'docs/archive'), /^reconciliation-\d{4}\.md$/),
  ])
    if (inText.test(readFileSync(path, 'utf8'))) found.push(shown(root, path));
  for (const path of files(join(root, 'docs/work/tasks'), /\.json$/)) {
    let task;
    try {
      task = JSON.parse(readFileSync(path, 'utf8'));
    } catch {
      continue;
    }
    // F-155-T03: a merge train names itself in the history of the steps it lands
    const history = Array.isArray(task.history) && task.history.some((e) => e?.pr === pr || e?.train === pr);
    if (history || (Array.isArray(task.prs) && task.prs.some((entry) => entry?.pr === pr)))
      found.push(shown(root, path));
  }
  return found;
}

/** B-370: the implemented steps that name no PR in `prs`, which no sweep can match to a merge and its CI. */
export function implementedWithoutPr(root) {
  const bare = [];
  for (const path of files(join(root, 'docs/work/tasks'), /\.json$/)) {
    let task;
    try {
      task = JSON.parse(readFileSync(path, 'utf8'));
    } catch {
      continue;
    }
    if (task.status === 'implemented' && !(Array.isArray(task.prs) && task.prs.length)) bare.push(task.id);
  }
  return bare;
}

/** A path relative to the root with `/` separators, the same on Windows (F-105, Windows CI 2026-11-18). */
const shown = (root, path) => relative(root, path).split(sep).join('/');

/** The PR this run checks, or why it is skipped. */
export function prFromEvent(event) {
  const pull = event?.pull_request;
  if (!pull || !Number.isInteger(pull.number)) return { skip: 'not a pull request run' };
  if (pull.user?.type === 'Bot') return { skip: `opened by ${pull.user.login ?? 'a bot'}` };
  return { pr: pull.number };
}

const RULE_PAGE = /^(?:core\/)?(?:AGENTS\.md|CLAUDE\.md|docs\/BACKLOG-RULES\.md|docs\/backlog\/.+\.md)$/;
// a rule change waits for its run (docs/agents/behaviour-checks.md): made, or before the release; never left out
const RAN = /Behaviour run:(?![\s*_]*(?:none|no|not|skipped|pending|later|todo)\b)[\s*_]*\S+ \S+/i;
// a review that is still to come, or that says "not ready", is none
const REVIEWED =
  /\bNo review:[\s*_]*\S+ \S+|(?<!No )\bReview:(?![\s*_]*(?:pending|(?:still )?open|not (?:yet|done)|to (?:do|come)|todo|later|waiting|none)\b)(?!.*\bnot (?:yet )?ready\b)[\s*_]*\S+ \S+/i;
/**
 * F-173-T26: what a pull request says about itself. `said`: its body, its commit messages and what its records say, so
 * a push repairs a missing line. `changed`: [{ path, lines }]; `reconciles`: it moves the project to another release.
 */
export function pullProblems({ pull, stamp, changed, said, reconciles }) {
  const problems = [];
  const main = stamp.defaultBranch ?? 'main',
    template = stamp.template?.path === '.',
    text = `${pull.body ?? ''}\n${said}`;
  // a draft may stand on another pull request; GitHub moves it to the default branch when that one merges
  if (pull.base?.ref && pull.base.ref !== main && !pull.draft)
    problems.push(`It goes to ${pull.base.ref}, not ${main}: merged there it would not reach ${main}.`);
  // each pull request of a train was read by itself, and a new release was read in the harness
  if (/^train\//.test(pull.head?.ref ?? '') || (reconciles && !template)) return problems;
  const kind = /Kind of change:[\s*_]*(rule change|wording fix)/i.exec(text)?.[1].toLowerCase();
  if (changed.some((c) => RULE_PAGE.test(c.path))) {
    if (!kind)
      problems.push('It changes a rule page: say "Kind of change: rule change" or "Kind of change: wording fix".');
    if ((template || stamp.behaviour?.runner) && kind === 'rule change' && !RAN.test(text))
      problems.push(
        'A rule change names its run, or when it comes: "Behaviour run: …" (docs/agents/behaviour-checks.md).',
      );
  }
  const ours = changed.filter((c) =>
    template
      ? /^(?:core|angular|solution)\/.*\.(?:[cm]?js|ya?ml)$/.test(c.path)
      : Object.hasOwn(stamp.forked ?? {}, c.path),
  );
  // a few lines need none (docs/agents/pull-requests.md, "Independent review")
  if (ours.reduce((n, c) => n + c.lines, 0) > 10 && !REVIEWED.test(text))
    problems.push(
      `It changes ${ours[0].path}, which every project gets: name the review by somebody who did not write it ("Review: …"), or why it has none ("No review: …").`,
    );
  return problems;
}

/** The change of this branch and what it says, or null outside a clone that has the base. */
function change(root, base, head) {
  const git = (...args) => {
    const r = spawnSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
    return r.status === 0 ? r.stdout : null;
  };
  // CI checks out a merge of the pull request with main as it is now, which may be past the base of the event: only what
  // the pull request itself brings counts, never what others merged meanwhile
  const [tip, own] = (git('rev-parse', 'HEAD^1', 'HEAD^2') ?? '').trim().split('\n');
  const merged = own && own === head;
  const to = merged ? own : 'HEAD';
  const from = git('merge-base', merged ? tip : base, to)?.trim();
  if (!from) return null;
  const changed = git('diff', '--numstat', '--no-renames', from, to)
    .split('\n')
    .filter(Boolean)
    .map((l) => l.split('\t'))
    .map(([more, less, path]) => ({ path, lines: (Number(more) || 0) + (Number(less) || 0) }));
  const added = git('diff', '--unified=0', from, to, '--', 'docs/work') ?? '';
  const said = [
    git('log', '--format=%B', `${from}..${to}`),
    ...added.split('\n').filter((l) => /^\+(?!\+\+)/.test(l)),
  ].join('\n');
  const version = (text) => {
    try {
      return JSON.parse(text).version;
    } catch {
      return undefined;
    }
  };
  const was = version(git('show', `${from}:.harness.json`));
  return { changed, said, reconciles: was !== undefined && was !== version(git('show', `${to}:.harness.json`)) };
}

function main(argv, env) {
  const bare = implementedWithoutPr(process.cwd());
  if (bare.length) {
    console.error(
      `${bare.join(', ')}: implemented but names no PR in "prs". Name the PR that implemented each step, or set it back ` +
        'to planned with the reason (B-370).',
    );
    return 1;
  }
  const flag = argv.indexOf('--pr');
  let target, pull;
  if (flag >= 0) {
    const pr = Number(argv[flag + 1]);
    if (!Number.isInteger(pr) || pr < 1) {
      console.error(`--pr needs a PR number, got ${argv[flag + 1] ?? 'nothing'}.`);
      return 1;
    }
    target = { pr };
  } else if (env.GITHUB_EVENT_PATH && existsSync(env.GITHUB_EVENT_PATH))
    ({ target, pull } = ((event) => ({ target: prFromEvent(event), pull: event.pull_request }))(
      JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8')),
    ));
  else target = { skip: 'no pull request event' };
  if ('skip' in target) {
    console.log(`PR record check skipped: ${target.skip}.`);
    return 0;
  }
  const here = pull?.base && change(process.cwd(), pull.base.sha, pull.head?.sha);
  if (here) {
    const stamp = existsSync('.harness.json') ? JSON.parse(readFileSync('.harness.json', 'utf8')) : {};
    const problems = pullProblems({ pull, stamp, ...here });
    if (problems.length) {
      console.error(problems.join('\n'));
      console.error('In the description it counts at the next push; in a commit message at once.');
      return 1;
    }
  }
  const found = findPrReferences(process.cwd(), target.pr);
  if (found.length) {
    console.log(`PR #${target.pr} is named in ${found.join(', ')}.`);
    return 0;
  }
  console.error(
    `PR #${target.pr} is named in no record. Name it by number in the record it changes (a link to /pull/${target.pr}), ` +
      `in its task file's "prs", or, for a change with no product record, in the reconciliation log entry: ${PLACES.join('; ')}. ` +
      'Push that before the checks finish (AGENTS.md, "What the agent does on its own").',
  );
  return 1;
}

const direct = (() => {
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1] ?? '');
  } catch {
    return false;
  }
})();
if (direct) process.exitCode = main(process.argv.slice(2), process.env);
