// @ts-check
// F-258-T10: new hours for the open steps of every project, from what closed steps like them really took. It prints a
// proposal and changes no project. A saved one is its own proof: it names the time and the commits it was made from, so
// --check makes it again and compares. --write puts a checked one in the step files of one checkout, never more hours
// than before without the owner's yes.
// Usage: npm run estimate:proposal -- [--save FILE [--weekly]] [--json] [--lang en|it]
//        npm run estimate:proposal -- --check FILE
//        npm run estimate:proposal -- --write FILE --repo FOLDER --checked-by NAME [--owner-said-yes]
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';
import { isRise, propose } from '../src/new-hours.ts';
import {
  dayOf,
  firstEstimates,
  git,
  kindOf,
  measure,
  projectOf,
  readEvidence,
  sizeOf,
  SOURCES,
  tasksAt,
  TASKS,
  writeChecked,
} from './step-evidence.mjs';

const WEEK = 7 * 24 * 3_600_000;
const WORDS = {
  en: {
    head: (/** @type {string} */ day, /** @type {number} */ n) => `New hours, proposed ${day} from ${n} closed steps`,
    project: (/** @type {string} */ p, /** @type {number} */ a, /** @type {number} */ b) =>
      `${p}: ${a} h left, ${b} h with the new hours`,
    line: (/** @type {string} */ kind, /** @type {number} */ n, /** @type {string} */ a, /** @type {number} */ b) =>
      `${kind}: ${n} steps, ${a} h to ${b} h`,
    none: 'no',
    from: { project: 'of this project', all: 'of all projects' },
    samples: 'steps',
    owner: 'more hours than before: for the owner',
    few: 'Unchanged, too few closed steps like them',
    kinds: { bug: 'bugs', feature: 'features' },
    sizes: { small: 'small', medium: 'medium', large: 'large', 'very large': 'very large' },
    holds: 'The proposal is what code makes again from the same jobs and commits.',
    changed: 'The proposal is not what code makes from the same jobs and commits.',
    fresh: 'The last proposal is less than a week old.',
    wrote: (/** @type {number} */ n, /** @type {number} */ left) =>
      `${n} step files were written; ${left} left as they are: changed since, or waiting for the owner.`,
  },
  it: {
    head: (/** @type {string} */ day, /** @type {number} */ n) => `Ore nuove, proposte il ${day} da ${n} passi chiusi`,
    project: (/** @type {string} */ p, /** @type {number} */ a, /** @type {number} */ b) =>
      `${p}: restano ${a} h, ${b} h con le ore nuove`,
    line: (/** @type {string} */ kind, /** @type {number} */ n, /** @type {string} */ a, /** @type {number} */ b) =>
      `${kind}: ${n} passi, da ${a} h a ${b} h`,
    none: 'nessuna',
    from: { project: 'di questo progetto', all: 'di tutti i progetti' },
    samples: 'passi',
    owner: 'più ore di prima: per il proprietario',
    few: 'Invariati, troppo pochi passi chiusi simili',
    kinds: { bug: 'errori', feature: 'funzioni' },
    sizes: { small: 'piccoli', medium: 'medi', large: 'grandi', 'very large': 'molto grandi' },
    holds: 'La proposta è quella che il codice rifà dagli stessi lavori e commit.',
    changed: 'La proposta non è quella che il codice fa dagli stessi lavori e commit.',
    fresh: "L'ultima proposta ha meno di una settimana.",
    wrote: (/** @type {number} */ n, /** @type {number} */ left) =>
      `Scritti ${n} file di passi; ${left} lasciati come sono: cambiati nel frattempo, o in attesa del proprietario.`,
  },
};

/**
 * @param {{ clones: string, db: string, index: string }} o
 * @param {{ at: string, commits: Record<string, string> }} from
 */
function make(o, { at, commits }) {
  const evidence = readEvidence(o.db, o.index, Date.parse(at));
  const read = Object.entries(commits).map(([project, commit]) => {
    const clone = join(o.clones, `${project}.git`);
    const tasks = tasksAt(clone, commit);
    return { project, tasks, estimates: tasks.length ? firstEstimates(clone, commit) : new Map() };
  });
  const measured = read.flatMap(({ project, tasks, estimates }) =>
    measure(project, tasks, estimates, evidence).flatMap(({ task, estimate, actual }) =>
      actual.known && estimate ? [{ project, kind: kindOf(task), estimate, workingHours: actual.workingHours }] : [],
    ),
  );
  const projects = read.map(({ project, tasks, estimates }) => {
    const open = tasks
      .filter((t) => (t.status === 'planned' || t.status === 'ready') && t.category !== 'owner-check')
      // The owner's own steps have no agent hours.
      .filter((t) => !t.effort.ownerKind && t.effort.agentHours !== 0)
      .map((t) => ({
        id: t.id,
        kind: kindOf(t),
        first: t.effort.baselineAgentHours || (estimates.get(t.id) ?? null),
        size: t.effort.size,
        hours: t.effort.agentHours ?? null,
      }));
    return { project, open: open.length, ...propose(project, open, measured, sizeOf) };
  });
  const body = { version: 2, at, commits, samples: measured.length, projects };
  return { ...body, digest: createHash('sha256').update(JSON.stringify(body)).digest('hex') };
}

/** @param {ReturnType<typeof make>} p @param {typeof WORDS.en | typeof WORDS.it} w */
function print(p, w) {
  console.log(w.head(p.at.slice(0, 10), p.samples));
  for (const { project, before, after, few, lines } of p.projects) {
    console.log(w.project(project, before, after));
    /** @type {Map<string, number>} */
    const groups = new Map();
    for (const l of lines) {
      const kind = l.kind === 'bug' || l.kind === 'feature' ? w.kinds[l.kind] : l.kind;
      const size = w.sizes[/** @type {'small'} */ (l.size)];
      const rise = isRise(l) ? `; ${w.owner}` : '';
      const key = JSON.stringify([
        `${kind}, ${size}`,
        String(l.old ?? w.none),
        l.new,
        `(${l.samples} ${w.samples} ${w.from[l.from]}${rise})`,
      ]);
      groups.set(key, (groups.get(key) ?? 0) + 1);
    }
    for (const [key, n] of [...groups].sort(([a], [b]) => a.localeCompare(b))) {
      const [kind, old, hours, samples] = JSON.parse(key);
      console.log(`- ${w.line(kind, n, old, hours)} ${samples}`);
    }
    if (few) console.log(`- ${w.few}: ${few}`);
  }
}

/** @param {string} file @returns {ReturnType<typeof make>} */
const saved = (file) => JSON.parse(readFileSync(file, 'utf8'));

/** Whether the live index in service reads the old figure from the basis. @param {string} index */
function saysBefore(index) {
  const ix = new DatabaseSync(index, { readOnly: true });
  try {
    return ix
      .prepare('PRAGMA table_info(step_hours)')
      .all()
      .some((c) => c['name'] === 'hours_before');
  } finally {
    ix.close();
  }
}

/** @param {string} repo @param {ReturnType<typeof make>} p @param {string} by @param {boolean} ownerSaidYes */
function write(repo, p, by, ownerSaidYes) {
  const project = projectOf(repo);
  const own = p.projects.find((x) => x.project === project);
  if (!own) throw Error(`The proposal says nothing of ${project}.`);
  /** @type {Map<string, string>} */
  const texts = new Map();
  for (const l of own.lines) {
    const file = join(repo, TASKS, `${l.id}.json`);
    if (!existsSync(file) || (isRise(l) && !ownerSaidYes)) continue;
    const task = JSON.parse(readFileSync(file, 'utf8'));
    const e = task.effort;
    if (!['planned', 'ready'].includes(task.status) || (e.agentHours ?? null) !== l.old) continue;
    const where = l.from === 'project' ? 'of this project' : 'of all projects';
    // The live index knows hours of this kind by the first words.
    const said = `New hours from closed steps ${p.at.slice(0, 10)}: ${l.samples} ${l.kind} steps ${where}, ${l.size}; ${l.old ?? 'no'} h before, checked by ${by}.`;
    const effort = {
      ...e,
      estimate: `${l.new} h agent`,
      basis: `${e.basis.trim().slice(0, 1999 - said.length)} ${said}`,
      reviewed: dayOf(Date.now()),
      agentHours: l.new,
      estimateAgentHours: l.new,
      ...(e.baselineAgentHours || l.old === null ? {} : { baselineAgentHours: l.old }),
    };
    texts.set(file, `${JSON.stringify({ ...task, effort }, null, 2)}\n`);
  }
  writeChecked(repo, texts);
  return { wrote: texts.size, left: own.lines.length - texts.size };
}

/** @param {string[]} argv */
function main(argv) {
  const { values: o } = parseArgs({
    args: argv,
    options: {
      save: { type: 'string' },
      weekly: { type: 'boolean' },
      check: { type: 'string' },
      write: { type: 'string' },
      repo: { type: 'string' },
      'checked-by': { type: 'string' },
      'owner-said-yes': { type: 'boolean', default: false },
      json: { type: 'boolean' },
      lang: { type: 'string', default: 'en' },
      clones: { type: 'string', default: join(homedir(), '.coordinator-index', 'clones') },
      ...SOURCES,
    },
  });
  if (o.lang !== 'en' && o.lang !== 'it') throw Error('--lang is en or it.');
  const w = WORDS[o.lang];
  const file = o.check ?? o.write;
  if (file) {
    const p = saved(file);
    if (JSON.stringify(make(o, p)) !== JSON.stringify(p)) {
      console.error(w.changed);
      process.exitCode = 1;
      return;
    }
    if (!o.write) return console.log(w.holds);
    if (!o.repo) throw Error('--repo names the folder of the project.');
    const by = o['checked-by']?.trim();
    if (!by)
      throw Error('--checked-by names who checked the proposal: another agent than the one that built the steps.');
    if (!saysBefore(o.index))
      throw Error(
        'Restart the live index first: this one cannot say what the hours were before, and queues would take more steps.',
      );
    const { wrote, left } = write(o.repo, p, by, o['owner-said-yes']);
    return console.log(w.wrote(wrote, left));
  }
  if (o.weekly) {
    if (!o.save) throw Error('--weekly needs --save.');
    if (existsSync(o.save) && Date.now() - Date.parse(saved(o.save).at) < WEEK) return console.log(w.fresh);
  }
  const names = readdirSync(o.clones)
    .filter((n) => n.endsWith('.git'))
    .map((n) => n.replace('.git', ''))
    .sort();
  if (!names.length) throw Error('The live index has no clone.');
  const commits = Object.fromEntries(
    names.map((n) => [
      n,
      git(join(o.clones, `${n}.git`), ['rev-parse', '--verify', 'refs/heads/main^{commit}']).trim(),
    ]),
  );
  const p = make(o, { at: new Date().toISOString(), commits });
  if (o.save) writeFileSync(o.save, `${JSON.stringify(p, null, 2)}\n`);
  if (o.json) console.log(JSON.stringify(p, null, 2));
  else print(p, w);
}

try {
  main(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 2;
}
