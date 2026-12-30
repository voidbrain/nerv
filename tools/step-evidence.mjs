// @ts-check
// F-258-T10: what the estimator's tools read: a project's step files, the first hours each was planned with (from Git)
// and, read-only, NERV's coding jobs and the merges the live index knows.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { quietTimes, sharedPullRequests, stepActual } from '../src/step-actuals.ts';
import { VERIFY_BRIEF } from '../src/queue-store.ts';
import { sizeOfHours } from './work-items.mjs';

export const TASKS = 'docs/work/tasks';
/** The databases, as options of a command. */
export const SOURCES = /** @type {const} */ ({
  db: { type: 'string', default: join(homedir(), '.nerv', 'nerv.sqlite') },
  index: { type: 'string', default: join(homedir(), '.coordinator-index', 'index.sqlite') },
});
/** The brief's words before its reason: "verify and close". */
const VERIFY = /** @type {string} */ (VERIFY_BRIEF.split(' (')[0]);

/** @param {string} repo @param {string[]} args @param {string} [input] */
export const git = (repo, args, input) =>
  execFileSync('git', ['-C', repo, ...args], {
    encoding: 'utf8',
    maxBuffer: 1024 * 1024 * 1024,
    stdio: ['pipe', 'pipe', 'pipe'],
    input: input ?? '',
  });

/** The project a checkout is of. @param {string} repo */
export const projectOf = (repo) =>
  String(
    git(repo, ['remote', 'get-url', 'origin'])
      .trim()
      .replace(/\.git$/, '')
      .split(/[/:]/)
      .at(-1),
  ).toLowerCase();

/**
 * Writes a project's files, unless its own backlog check refuses them: then every file is as it was.
 * @param {string} repo @param {ReadonlyMap<string, string>} files
 */
export function writeChecked(repo, files) {
  const before = new Map([...files.keys()].map((f) => [f, existsSync(f) ? readFileSync(f, 'utf8') : null]));
  for (const [file, text] of files) writeFileSync(file, text);
  const check = join(repo, 'tools/work-items.mjs');
  if (!existsSync(check)) return;
  const ran = spawnSync(process.execPath, [check, 'check'], { cwd: repo, encoding: 'utf8', maxBuffer: 1 << 28 });
  if (ran.status === 0) return;
  for (const [file, text] of before)
    if (text === null) rmSync(file);
    else writeFileSync(file, text);
  throw Error(`Nothing was written: the project's own check refuses these hours. ${ran.stderr.trim().slice(0, 300)}`);
}

/** The step files of a commit. @param {string} repo @param {string} commit @returns {any[]} */
export function tasksAt(repo, commit) {
  const names = git(repo, ['ls-tree', '-r', '--name-only', commit, '--', TASKS])
    .split('\n')
    .filter((n) => n.endsWith('.json'));
  if (!names.length) return [];
  const answer = Buffer.from(git(repo, ['cat-file', '--batch'], names.map((n) => `${commit}:${n}\n`).join('')));
  const tasks = [];
  for (let at = 0; at < answer.length;) {
    const end = answer.indexOf(10, at);
    const size = Number(answer.toString('utf8', at, end).split(' ')[2]);
    tasks.push(JSON.parse(answer.toString('utf8', end + 1, end + 1 + size)));
    at = end + size + 2;
  }
  return tasks;
}

/** The first hours each step was planned with: closing sets the hours left to 0. @param {string} repo @param {string} [commit] */
export function firstEstimates(repo, commit = 'HEAD') {
  /** @type {Map<string, number>} */
  const first = new Map();
  let id = '';
  const options = ['--reverse', '--no-merges', '--no-ext-diff', '--format=', '-p', '-U0'];
  for (const line of git(repo, ['log', ...options, commit, '--', TASKS]).split('\n')) {
    const file = /^\+\+\+ b\/.*\/([BF]-\d{3}-T\d{2})\.json$/.exec(line);
    if (file) id = String(file[1]);
    const hours = Number(/^\+ +"agentHours": ([\d.]+)/.exec(line)?.[1] ?? 0);
    if (hours > 0 && !first.has(id)) first.set(id, hours);
  }
  return first;
}

/**
 * The hours each step had before they were first counted from closed steps: what the first commit that changed them took
 * away, among the commits that also changed one of `proofs`, the files every such write leaves. Undefined when it had none.
 * @param {string} repo @param {string} commit @param {string[]} proofs
 */
export function hoursBeforeCounted(repo, commit, proofs) {
  /** @type {Map<string, number | undefined>} */
  const before = new Map();
  const counting = new Set(git(repo, ['log', '--no-merges', '--format=%H', commit, '--', ...proofs]).split('\n'));
  let counts = false;
  let id = '';
  /** @type {number | undefined} */
  let old;
  const options = ['--reverse', '--no-merges', '--no-ext-diff', '--format=commit %H', '-p', '-U0'];
  for (const line of git(repo, ['log', ...options, commit, '--', TASKS]).split('\n')) {
    if (line.startsWith('commit ')) counts = counting.has(line.slice(7));
    if (line.startsWith('diff --git ')) {
      id = /\/([BF]-\d{3}-T\d{2})\.json$/.exec(line)?.[1] ?? '';
      old = undefined;
    }
    const hours = /^([-+]) +"agentHours": ([\d.]+)/.exec(line);
    if (hours?.[1] === '-') old = Number(hours[2]);
    else if (hours && counts && id && !before.has(id)) before.set(id, old);
  }
  return before;
}

/** The jobs and merges up to `until`, of every project. @param {string} nerv @param {string} index @param {number} [until] */
export function readEvidence(nerv, index, until = Infinity) {
  const db = new DatabaseSync(nerv, { readOnly: true });
  const ix = new DatabaseSync(index, { readOnly: true });
  try {
    const rows = /** @type {any[]} */ (
      db
        .prepare(
          `SELECT r.repo_id, r.step_id, r.started, r.ended, r.state, r.result, r.detail, coalesce(r.pr, s.pr) AS pr,
             s.state AS outcome, j.job_id AS queued, b.brief FROM coding_runs r LEFT JOIN queue_jobs j ON j.job_id = r.job_id
           LEFT JOIN queue_steps s ON s.queue = j.queue AND s.batch = j.batch AND s.step = j.step
           LEFT JOIN queue_step_briefs b ON b.queue = j.queue AND b.batch = j.batch AND b.step = j.step
           WHERE r.ended IS NOT NULL AND r.step_id IS NOT NULL`,
        )
        .all()
    ).filter((r) => Date.parse(r.ended) <= until);
    const merges = /** @type {any[]} */ (ix.prepare('SELECT repo, number, merged_at FROM merged_prs').all()).filter(
      (m) => Date.parse(m.merged_at) <= until,
    );
    const queued = rows.filter((r) => r.queued).map((r) => Date.parse(r.started));
    if (!queued.length) throw Error('NERV has no job of a queue.');
    return {
      since: Math.min(...queued),
      runs: rows.map((r) => ({
        project: String(r.repo_id),
        step: String(r.step_id),
        started: Date.parse(r.started),
        ended: Date.parse(r.ended),
        // A provider that refused the job ended it as "completed" before NERV told the two apart.
        completed: r.state === 'completed' && !/^codex exit \d/.test(r.detail ?? ''),
        changed: r.result !== 'no-changes' && r.outcome !== 'skipped',
        verify: String(r.brief ?? '').startsWith(VERIFY),
        pr: r.pr === null ? null : Number(r.pr),
      })),
      merges: merges.map((m) => ({ project: String(m.repo), pr: Number(m.number), at: Date.parse(m.merged_at) })),
      quiet: quietTimes([
        ...rows.flatMap((r) => [Date.parse(r.started), Date.parse(r.ended)]),
        ...merges.map((m) => Date.parse(m.merged_at)),
      ]),
    };
  } finally {
    db.close();
    ix.close();
  }
}

/** @param {number} time */
export const dayOf = (time) => new Date(time).toISOString().slice(0, 10);

/** A bug or a feature when it is code; else what its record calls it. @param {any} task @returns {string} */
export const kindOf = (task) =>
  task.category && task.category !== 'code' ? task.category : task.id.startsWith('B') ? 'bug' : 'feature';

/** small, medium, large or very large. @param {number} hours */
export const sizeOf = (hours) => sizeOfHours(hours).replace(/^\S+ /, '').toLowerCase();

/**
 * What each step closed since NERV keeps its queues' jobs really took; the owner's own steps are not among them.
 * @param {string} project @param {any[]} tasks @param {ReadonlyMap<string, number>} estimates
 * @param {ReturnType<typeof readEvidence>} evidence
 */
export function measure(project, tasks, estimates, { since, runs, merges, quiet }) {
  /** @type {Map<string, typeof runs>} */
  const byStep = new Map();
  for (const r of runs) if (r.project === project) byStep.set(r.step, [...(byStep.get(r.step) ?? []), r]);
  const merged = new Map(merges.filter((m) => m.project === project).map((m) => [m.pr, m.at]));
  const steps = tasks.map((task) => ({ id: task.id, prs: task.prs ?? [] }));
  const shared = sharedPullRequests(steps, new Set(byStep.keys()));
  const from = dayOf(since);
  return tasks
    .filter((t) => t.status === 'closed' && t.category !== 'owner-check' && t.effort?.reviewed >= from)
    .map((task) => ({
      task,
      /** @type {number | undefined} */
      estimate: task.effort.baselineAgentHours ?? estimates.get(task.id),
      actual: stepActual({ id: task.id, prs: task.prs ?? [] }, byStep.get(task.id) ?? [], {
        merged,
        shared,
        quiet,
        since,
      }),
    }));
}
