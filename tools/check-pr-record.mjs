// F-105: a pull request names itself in the backlog before it merges, so the ledger never falls behind main.
// B-370: and no implemented step is left naming no PR, on every run.
// Reads the PR number from the GitHub event (or --pr N) and looks for it in the record sources (their note fragments
// included, harness 14.6.0), the task files' `prs` and `history` entries and the reconciliation log on the branch. Skips runs with no
// PR and bot-authored PRs.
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
  let target;
  if (flag >= 0) target = { pr: Number(argv[flag + 1]) };
  else if (env.GITHUB_EVENT_PATH && existsSync(env.GITHUB_EVENT_PATH))
    target = prFromEvent(JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8')));
  else target = { skip: 'no pull request event' };
  if ('skip' in target) {
    console.log(`PR record check skipped: ${target.skip}.`);
    return 0;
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
