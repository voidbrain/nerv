// @ts-check
// F-258-T10: the real hours of closed steps, from NERV's coding jobs and the merges the live index knows. It prints
// what it found; with --write it fills effort.actualAgentHours (from start to merge, in quarter hours, "measured") and
// the first estimate when closing lost it, and says in the basis why a step has none. It never replaces a figure and
// opens both databases read-only.
// Usage: npm run estimate:actuals -- --repo FOLDER [--write] [--json] [--lang en|it] [--db FILE] [--index FILE]
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';
import { quietTimes, ratios, sharedPullRequests, stepActual, UNKNOWN } from '../src/step-actuals.ts';
import { VERIFY_BRIEF } from '../src/queue-store.ts';
import { sizeOfHours } from './work-items.mjs';

const TASKS = 'docs/work/tasks';
/** The brief's words before its reason: "verify and close". */
const VERIFY = /** @type {string} */ (VERIFY_BRIEF.split(' (')[0]);

/** What a step's basis says; records are in English. */
const NO_ACTUAL = {
  outside: 'the work was done outside the queues.',
  older: 'the work is older than the job history.',
  'part-outside': 'part of the work was done outside the queues.',
  'no-build': 'its jobs only closed it, changed nothing or were stopped.',
  several: 'one job did the work of several steps.',
  'not-merged': 'the merge of its work is not known.',
  pause: 'its time holds a pause nobody recorded.',
};
const WORDS = {
  en: {
    head: (/** @type {string} */ p, /** @type {string} */ d) =>
      `${p}: steps closed since ${d}, when NERV began to keep the jobs of its queues`,
    had: 'Had their real hours already',
    found: 'Real hours found',
    not: 'Not known',
    outside: 'the work was done outside the queues',
    older: 'the work is older than the job history',
    'part-outside': 'part of the work was done outside the queues',
    'no-build': 'the jobs only closed the step, changed nothing or were stopped',
    several: 'one job did several steps',
    'not-merged': 'the merge of the work is not known',
    pause: 'the time holds a pause nobody recorded',
    middle: (/** @type {number} */ n) =>
      `Real hours for each estimated hour, the middle value (${n} steps with an estimate)`,
    line: (/** @type {string} */ m, /** @type {string} */ w) => `${m} from start to merge, ${w} of working time`,
    few: 'too few to say',
    samples: 'steps',
    bug: 'bugs',
    feature: 'features',
    small: 'small',
    medium: 'medium',
    large: 'large',
    'very large': 'very large',
    wrote: (/** @type {number} */ n) => `${n} step files were written.`,
    dry: 'Nothing was written. Add --write to fill them.',
  },
  it: {
    head: (/** @type {string} */ p, /** @type {string} */ d) =>
      `${p}: passi chiusi dal ${d}, da quando NERV conserva i lavori delle sue code`,
    had: 'Avevano già le ore reali',
    found: 'Ore reali trovate',
    not: 'Non note',
    outside: 'il lavoro è stato fatto fuori dalle code',
    older: 'il lavoro è più vecchio della storia dei lavori',
    'part-outside': 'una parte del lavoro è stata fatta fuori dalle code',
    'no-build': 'i lavori hanno solo chiuso il passo, non hanno cambiato nulla o sono stati fermati',
    several: 'un solo lavoro ha fatto più passi',
    'not-merged': 'non si sa quando il lavoro è stato unito al ramo principale',
    pause: 'il tempo contiene una pausa che nessuno ha annotato',
    middle: (/** @type {number} */ n) =>
      `Ore reali per ogni ora stimata, il valore di mezzo (${n} passi con una stima)`,
    line: (/** @type {string} */ m, /** @type {string} */ w) => `${m} dall'inizio all'unione, ${w} di lavoro`,
    few: 'troppo pochi per dirlo',
    samples: 'passi',
    bug: 'errori',
    feature: 'funzioni',
    small: 'piccoli',
    medium: 'medi',
    large: 'grandi',
    'very large': 'molto grandi',
    wrote: (/** @type {number} */ n) => `Scritti ${n} file di passi.`,
    dry: 'Non è stato scritto nulla. Aggiungi --write per riempirli.',
  },
};

/** @param {string} repo @param {string[]} args */
const git = (repo, ...args) =>
  execFileSync('git', ['-C', repo, ...args], {
    encoding: 'utf8',
    maxBuffer: 1024 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

/** The first hours each step was planned with: closing sets the hours left to 0. @param {string} repo */
function firstEstimates(repo) {
  /** @type {Map<string, number>} */
  const first = new Map();
  let id = '';
  for (const line of git(
    repo,
    'log',
    '--reverse',
    '--no-merges',
    '--no-ext-diff',
    '--format=',
    '-p',
    '-U0',
    '--',
    TASKS,
  ).split('\n')) {
    const file = /^\+\+\+ b\/.*\/([BF]-\d{3}-T\d{2})\.json$/.exec(line);
    if (file) id = String(file[1]);
    const hours = Number(/^\+ +"agentHours": ([\d.]+)/.exec(line)?.[1] ?? 0);
    if (hours > 0 && !first.has(id)) first.set(id, hours);
  }
  return first;
}

/** @param {string} project @param {string} nerv @param {string} index */
function readEvidence(project, nerv, index) {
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
           WHERE r.ended IS NOT NULL`,
        )
        .all()
    );
    const merges = /** @type {any[]} */ (ix.prepare('SELECT repo, number, merged_at FROM merged_prs').all());
    const own = merges.filter((m) => m.repo === project);
    if (!own.length) throw Error(`The live index knows no merge of ${project}.`);
    const jobs = rows.filter((r) => r.repo_id === project && r.step_id);
    if (!jobs.length) throw Error(`NERV has no coding job of ${project}.`);
    const queued = rows.filter((r) => r.queued).map((r) => Date.parse(r.started));
    if (!queued.length) throw Error('NERV has no job of a queue.');
    const since = Math.min(...queued);
    return {
      since,
      runs: jobs.map((r) => ({
        step: String(r.step_id),
        started: Date.parse(r.started),
        ended: Date.parse(r.ended),
        // A provider that refused the job ended it as "completed" before NERV told the two apart.
        completed: r.state === 'completed' && !/^codex exit \d/.test(r.detail ?? ''),
        changed: r.result !== 'no-changes' && r.outcome !== 'skipped',
        verify: String(r.brief ?? '').startsWith(VERIFY),
        pr: r.pr === null ? null : Number(r.pr),
      })),
      merged: new Map(own.map((m) => [Number(m.number), Date.parse(m.merged_at)])),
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

/** Real hours in quarters, as the records hold them; the exact figures stand in the basis. @param {number} hours */
const quarters = (hours) => Math.max(0.25, Math.round(hours * 4) / 4);

/** @param {string[]} argv */
function main(argv) {
  const { values: o } = parseArgs({
    args: argv,
    options: {
      repo: { type: 'string' },
      write: { type: 'boolean' },
      json: { type: 'boolean' },
      lang: { type: 'string', default: 'en' },
      db: { type: 'string', default: join(homedir(), '.nerv', 'nerv.sqlite') },
      index: { type: 'string', default: join(homedir(), '.coordinator-index', 'index.sqlite') },
    },
  });
  if (!o.repo) throw Error('--repo names the folder of the project.');
  if (o.lang !== 'en' && o.lang !== 'it') throw Error('--lang is en or it.');
  const repo = o.repo;
  const project =
    git(repo, 'remote', 'get-url', 'origin')
      .trim()
      .replace(/\.git$/, '')
      .split(/[/:]/)
      .at(-1)
      ?.toLowerCase() ?? '';
  const files = readdirSync(join(repo, TASKS))
    .filter((name) => name.endsWith('.json'))
    .map((name) => join(repo, TASKS, name));
  const tasks = files.map((file) => ({ file, task: JSON.parse(readFileSync(file, 'utf8')) }));
  const { runs, since: from, merged, quiet } = readEvidence(project, o.db, o.index);
  const since = new Date(from).toISOString().slice(0, 10);
  /** @type {Map<string, typeof runs>} */
  const byStep = new Map();
  for (const r of runs) byStep.set(r.step, [...(byStep.get(r.step) ?? []), r]);
  const steps = tasks.map(({ task }) => ({ id: task.id, prs: task.prs ?? [] }));
  const shared = sharedPullRequests(steps, new Set(byStep.keys()));
  const estimates = firstEstimates(repo);

  const closed = tasks.filter(
    ({ task: t }) => t.status === 'closed' && t.category !== 'owner-check' && t.effort.reviewed >= since,
  );
  const had = closed.filter(({ task: { effort: e } }) => 'actualAgentHours' in e || 'actualDays' in e).length;
  const looked = closed
    .filter(({ task: { effort: e } }) => !('actualAgentHours' in e || 'actualDays' in e))
    .map(({ file, task }) => ({
      file,
      task,
      estimate: task.effort.baselineAgentHours ?? estimates.get(task.id),
      actual: stepActual({ id: task.id, prs: task.prs ?? [] }, byStep.get(task.id) ?? [], {
        merged,
        shared,
        quiet,
        since: from,
      }),
    }));

  let wrote = 0;
  if (o.write)
    for (const { file, task, estimate, actual } of looked) {
      const e = task.effort;
      if (!actual.known && e.basis.includes('No actual:')) continue;
      const said = actual.known
        ? `Measured from the coding jobs: working time ${actual.workingHours} h; from start to merge ${actual.mergeHours} h.`
        : `No actual: ${NO_ACTUAL[actual.why]}`;
      const effort = {
        ...e,
        // The basis holds 2,000 characters: what was written before is cut, never what was measured.
        basis: `${e.basis.trim().slice(0, 1999 - said.length)} ${said}`,
        ...(actual.known
          ? {
              ...(estimate === undefined ? {} : { baselineAgentHours: estimate }),
              actualAgentHours: quarters(actual.mergeHours),
              actualSource: 'measured',
            }
          : {}),
      };
      writeFileSync(file, `${JSON.stringify({ ...task, effort }, null, 2)}\n`);
      wrote += 1;
    }

  const samples = looked.flatMap(({ task, estimate, actual }) =>
    actual.known && estimate ? [{ id: task.id, estimate, ...actual }] : [],
  );
  const table = ratios(samples, (h) => sizeOfHours(h).replace(/^\S+ /, '').toLowerCase());
  if (o.json) {
    const list = looked.map(({ task, estimate, actual }) => ({ id: task.id, estimate: estimate ?? null, ...actual }));
    console.log(JSON.stringify({ project, since, had, wrote, ratios: table, steps: list }, null, 2));
    return;
  }
  const w = WORDS[o.lang];
  const unknown = looked.flatMap(({ actual }) => (actual.known ? [] : [actual.why]));
  console.log(w.head(project, since));
  console.log(`${w.had}: ${had}`);
  console.log(`${w.found}: ${looked.length - unknown.length}`);
  console.log(`${w.not}: ${unknown.length}`);
  for (const why of UNKNOWN) {
    const n = unknown.filter((u) => u === why).length;
    if (n) console.log(`- ${w[why]}: ${n}`);
  }
  console.log(w.middle(samples.length));
  for (const r of table) {
    const size = w[/** @type {'small' | 'medium' | 'large' | 'very large'} */ (r.size)];
    const said = r.merge === null ? w.few : w.line(`×${r.merge}`, `×${r.working}`);
    console.log(`- ${w[r.kind]}, ${size}: ${said} (${r.samples} ${w.samples})`);
  }
  console.log(o.write ? w.wrote(wrote) : w.dry);
}

try {
  main(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 2;
}
