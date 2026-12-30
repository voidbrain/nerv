// @ts-check
// F-258-T10: the real hours of closed steps, from NERV's coding jobs and the merges the live index knows. It prints
// what it found; with --write it fills effort.actualAgentHours (the jobs' working time, in steps of three minutes, "measured";
// the time from start to merge stands beside it in the basis) and the first estimate when closing lost it. One file of
// the project, docs/work/real-hours.json, says why the other steps have none. It never replaces a figure and opens both
// databases read-only.
// Usage: npm run estimate:actuals -- --repo FOLDER [--write] [--json] [--lang en|it] [--db FILE] [--index FILE]
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { roundHours } from '../src/new-hours.ts';
import { ratios, REAL_HOURS, UNKNOWN } from '../src/step-actuals.ts';
import {
  dayOf,
  firstEstimates,
  kindOf,
  measure,
  projectOf,
  readEvidence,
  sizeOf,
  SOURCES,
  TASKS,
  writeChecked,
} from './step-evidence.mjs';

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

/** @param {string[]} argv */
function main(argv) {
  const { values: o } = parseArgs({
    args: argv,
    options: {
      repo: { type: 'string' },
      write: { type: 'boolean' },
      json: { type: 'boolean' },
      lang: { type: 'string', default: 'en' },
      ...SOURCES,
    },
  });
  if (!o.repo) throw Error('--repo names the folder of the project.');
  if (o.lang !== 'en' && o.lang !== 'it') throw Error('--lang is en or it.');
  const repo = o.repo;
  const project = projectOf(repo);
  const files = new Map(
    readdirSync(join(repo, TASKS))
      .filter((name) => name.endsWith('.json'))
      .map((name) => [name.replace('.json', ''), join(repo, TASKS, name)]),
  );
  const tasks = [...files.values()].map((file) => JSON.parse(readFileSync(file, 'utf8')));
  const evidence = readEvidence(o.db, o.index);
  if (!evidence.merges.some((m) => m.project === project)) throw Error(`The live index knows no merge of ${project}.`);
  const since = dayOf(evidence.since);
  const closed = measure(project, tasks, firstEstimates(repo), evidence);
  const has = (/** @type {any} */ { effort: e }) => 'actualAgentHours' in e || 'actualDays' in e;
  const had = closed.filter(({ task }) => has(task)).length;
  const looked = closed.filter(({ task }) => !has(task));
  const unknown = looked.flatMap(({ actual }) => (actual.known ? [] : [actual.why]));

  let wrote = 0;
  if (o.write) {
    /** @type {Map<string, string>} */
    const texts = new Map();
    for (const { task, estimate, actual } of looked) {
      if (!actual.known) continue;
      const e = task.effort;
      const said = `Measured from the coding jobs: working time ${actual.workingHours} h; from start to merge ${actual.mergeHours} h.`;
      const effort = {
        ...e,
        // The basis holds 2,000 characters: what was written before is cut, never what was measured.
        basis: `${e.basis.trim().slice(0, 1999 - said.length)} ${said}`,
        ...(estimate === undefined ? {} : { baselineAgentHours: estimate }),
        actualAgentHours: roundHours(actual.workingHours),
        actualSource: 'measured',
      };
      texts.set(String(files.get(task.id)), `${JSON.stringify({ ...task, effort }, null, 2)}\n`);
      wrote += 1;
    }
    const why = Object.fromEntries(
      UNKNOWN.flatMap((u) => {
        const n = unknown.filter((x) => x === u).length;
        return n ? [[u, n]] : [];
      }),
    );
    const said = { through: dayOf(Date.now()), since, known: had + wrote, unknown: why };
    texts.set(join(repo, REAL_HOURS), `${JSON.stringify(said, null, 2)}\n`);
    writeChecked(repo, texts);
  }

  const samples = looked.flatMap(({ task, estimate, actual }) =>
    actual.known && estimate ? [{ kind: kindOf(task), estimate, ...actual }] : [],
  );
  const table = ratios(samples, sizeOf);
  if (o.json) {
    const list = looked.map(({ task, estimate, actual }) => ({ id: task.id, estimate: estimate ?? null, ...actual }));
    console.log(JSON.stringify({ project, since, had, wrote, ratios: table, steps: list }, null, 2));
    return;
  }
  const w = WORDS[o.lang];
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
    console.log(
      `- ${r.kind === 'bug' || r.kind === 'feature' ? w[r.kind] : r.kind}, ${size}: ${said} (${r.samples} ${w.samples})`,
    );
  }
  console.log(o.write ? w.wrote(wrote) : w.dry);
}

try {
  main(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 2;
}
