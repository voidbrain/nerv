// @ts-check
// F-258-T10: new hours for the open steps of every project, from what closed steps like them really took. It prints a
// proposal and changes no project. A saved one is its own proof: it names the time and the commits it was made from, so
// --check makes it again and compares. --write puts a checked one in the step files of one checkout, never more hours
// than before without the owner's yes. What checked it is a review by somebody else than the writer: a JSON file with the
// proposal's digest, `reader`, `at`, `verdict` (agree or changes), `findings` (what was read and found) and, for a project
// whose hours change by more than a quarter, `largest`: { PROJECT: [hours before, hours after] }. It lands with the hours.
// Usage: npm run estimate:proposal -- [--save FILE [--weekly]] [--json] [--lang en|it]
//        npm run estimate:proposal -- --check FILE
//        npm run estimate:proposal -- --write FILE --repo FOLDER --by NAME --review FILE [--owner-said-yes]
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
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

/** The largest change of a project's hours in one write that its review need not name. */
const LARGEST = 0.25;
/** Where the reviews of written proposals are kept in a project. */
const REVIEWS = 'docs/work/hours-reviews';
/** The rises that wait for the owner's yes, with the day each was told: it stays until they answer. */
const WAITING = 'docs/work/hours-waiting.json';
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
    told: 'Waiting for the owner, told now',
    still: (/** @type {string} */ day) => `Still waiting for the owner, told ${day}`,
    rise: (/** @type {string} */ id, /** @type {number} */ a, /** @type {number} */ b, /** @type {string} */ why) =>
      `${id}: ${a} h to ${b} h (${why})`,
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
    told: 'In attesa del proprietario, detto ora',
    still: (/** @type {string} */ day) => `Ancora in attesa del proprietario, detto il ${day}`,
    rise: (/** @type {string} */ id, /** @type {number} */ a, /** @type {number} */ b, /** @type {string} */ why) =>
      `${id}: da ${a} h a ${b} h (${why})`,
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

/** The projects whose steps the live index counts. @param {string} index @returns {string[]} */
function counted(index) {
  const ix = new DatabaseSync(index, { readOnly: true });
  try {
    // An index without that table counts none yet.
    if (!ix.prepare("SELECT 1 FROM sqlite_master WHERE name = 'step_hours'").get()) return [];
    return ix
      .prepare('SELECT DISTINCT repo FROM step_hours')
      .all()
      .map((r) => String(r['repo']));
  } finally {
    ix.close();
  }
}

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

/**
 * The review of this proposal, when it stands: of the same proposal, by somebody else, and with what he found.
 * @param {string} file @param {ReturnType<typeof make>} p @param {string} writer
 * @returns {{ proposal: string, reader: string, at: string, verdict: string, findings: string[], largest?: Record<string, number[]> }}
 */
function reviewOf(file, p, writer) {
  const r = JSON.parse(readFileSync(file, 'utf8'));
  const name = (/** @type {unknown} */ v) => (typeof v === 'string' ? v.trim() : '');
  if (r?.proposal !== p.digest) throw Error('The review is of another proposal.');
  if (!name(r.reader)) throw Error('The review does not name its reader.');
  if (name(r.reader).toLowerCase() === writer.toLowerCase())
    throw Error('The review must be by somebody else than the one who writes.');
  if (!(Date.parse(r.at) >= Date.parse(p.at))) throw Error('The review is older than the proposal, or has no time.');
  if (r.verdict !== 'agree') throw Error('The review does not agree with the proposal.');
  if (!Array.isArray(r.findings) || !r.findings.length || !r.findings.every(name))
    throw Error('The review has no findings: what was read, and what was found.');
  return { ...r, reader: name(r.reader) };
}

/**
 * @param {string} repo @param {ReturnType<typeof make>} p @param {ReturnType<typeof reviewOf>} review
 * @param {string} writer @param {boolean} ownerSaidYes
 */
function write(repo, p, review, writer, ownerSaidYes) {
  const project = projectOf(repo);
  const own = p.projects.find((x) => x.project === project);
  if (!own) throw Error(`The proposal says nothing of ${project}.`);
  /** The hours that go down and up in what is written: a rise that waits, or a step that moved, is in neither. */
  let less = 0;
  let more = 0;
  /** @type {Map<string, string>} */
  const texts = new Map();
  /** The rises left out because they wait for the owner. @type {{ id: string, before: number, after: number, why: string }[]} */
  const waiting = [];
  for (const l of own.lines) {
    const file = join(repo, TASKS, `${l.id}.json`);
    if (!existsSync(file)) continue;
    const task = JSON.parse(readFileSync(file, 'utf8'));
    const e = task.effort;
    if (!['planned', 'ready'].includes(task.status) || (e.agentHours ?? null) !== l.old) continue;
    if (isRise(l) && !ownerSaidYes) {
      const from = l.from === 'project' ? 'of this project' : 'of all projects';
      waiting.push({
        id: l.id,
        before: /** @type {number} */ (l.old),
        after: l.new,
        why: `closed ${l.kind} steps ${from}, ${l.size}, took more than planned: ${l.samples} steps`,
      });
      continue;
    }
    less += Math.max(0, (l.old ?? 0) - l.new);
    more += Math.max(0, l.new - (l.old ?? 0));
    const where = l.from === 'project' ? 'of this project' : 'of all projects';
    // The live index knows hours of this kind by the first words.
    const said = `New hours from closed steps ${p.at.slice(0, 10)}: ${l.samples} ${l.kind} steps ${where}, ${l.size}; ${l.old ?? 'no'} h before, checked by ${review.reader}.`;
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
  const { before } = own;
  const round = (/** @type {number} */ h) => Math.round(h * 100) / 100;
  [less, more] = [round(less), round(more)];
  const after = round(before - less + more);
  const named = review.largest?.[project];
  // Both ways count: a rise does not make up for a cut.
  if (less + more > before * LARGEST && !(named?.[0] === before && named[1] === after))
    throw Error(
      `${project} would go from ${before} h to ${after} h (${less} h less, ${more} h more), more than a quarter: the review must name both figures.`,
    );
  const wrote = texts.size;
  // What waits for the owner stays in one file until they answer; a rise already there keeps the day it was told.
  const card = join(repo, WAITING);
  /** @type {{ id: string, before: number, after: number, why: string, told: string }[]} */
  const told = existsSync(card) ? JSON.parse(readFileSync(card, 'utf8')).rises : [];
  const known = (/** @type {typeof waiting[number]} */ r) =>
    told.find((t) => t.id === r.id && t.before === r.before && t.after === r.after);
  const rises = waiting.map((r) => ({ ...r, told: known(r)?.told ?? dayOf(Date.now()) }));
  const fresh = waiting.filter((r) => !known(r)).map((r) => r.id);
  if (wrote || waiting.length) {
    const kept = join(repo, REVIEWS, `${p.digest.slice(0, 12)}.json`);
    mkdirSync(dirname(kept), { recursive: true });
    texts.set(
      kept,
      `${JSON.stringify({ ...review, writer, project, before, after, less, more, waiting }, null, 2)}\n`,
    );
  }
  if (rises.length || told.length) texts.set(card, `${JSON.stringify({ project, rises }, null, 2)}\n`);
  writeChecked(repo, texts);
  return { wrote, left: own.lines.length - wrote, rises, fresh };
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
      'by': { type: 'string' },
      'review': { type: 'string' },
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
    const by = o.by?.trim();
    if (!by || !o.review) throw Error('--by names who writes, and --review the file with the review by somebody else.');
    const review = reviewOf(o.review, p, by);
    if (!saysBefore(o.index))
      throw Error(
        'Restart the live index first: this one cannot say what the hours were before, and queues would take more steps.',
      );
    const { wrote, left, rises, fresh } = write(o.repo, p, review, by, o['owner-said-yes']);
    console.log(w.wrote(wrote, left));
    // One notice for the owner: the new rises once, then they are only counted as still waiting.
    const lines = (/** @type {typeof rises} */ list) => list.map((r) => `- ${w.rise(r.id, r.before, r.after, r.why)}`);
    const news = rises.filter((r) => fresh.includes(r.id));
    if (news.length) console.log([`${w.told}:`, ...lines(news)].join('\n'));
    const old = rises.filter((r) => !fresh.includes(r.id));
    for (const day of [...new Set(old.map((r) => r.told))])
      console.log([`${w.still(day)}:`, ...lines(old.filter((r) => r.told === day))].join('\n'));
    return;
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
  const lost = counted(o.index).filter((n) => !names.includes(n));
  if (lost.length) throw Error(`The live index counts these projects and has no clone of them: ${lost.join(', ')}.`);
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
