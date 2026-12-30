// @ts-check
// F-258-T10: the new hours of every project as the estimator's two tools make, say and write them: tools/estimate-proposal.mjs
// for a person, tools/estimate-weekly.mjs for NERV once a week.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { isOwnersStep } from '../src/live-index.ts';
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
  tasksAt,
  TASKS,
  writeChecked,
} from './step-evidence.mjs';

/** What the proposal says to a person. */
export const WORDS = {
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

/** The hours a step was planned with, as its first new hours said them. @param {unknown} basis @returns {{ planned?: number | undefined }} */
function plannedBefore(basis) {
  const said = /New hours from closed steps \d{4}-\d{2}-\d{2}: [^;]*; (\d+(?:\.\d+)?|no) h before,/.exec(String(basis));
  return said ? { planned: said[1] === 'no' ? undefined : Number(said[1]) } : {};
}

/** Of the new hours a step got week after week, the first says what it was planned with; the last is written anew. @param {string} basis */
function firstOnly(basis) {
  let n = 0;
  return basis.replace(
    / ?New hours from closed steps \d{4}-\d{2}-\d{2}: [^;]*; \S+ h before, checked by .*?\.(?= |$)/g,
    (said) => (n++ ? '' : said),
  );
}

/**
 * @param {{ clones: string, db: string, index: string }} o
 * @param {{ at: string, commits: Record<string, string> }} from
 */
export function make(o, { at, commits }) {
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
      .filter((t) => t.status === 'planned' || t.status === 'ready')
      // The same rule as the page's hours: the owner's own steps have no hours of an agent.
      .filter((t) => !isOwnersStep({ ...t.effort, category: t.category }) && t.effort.agentHours !== 0)
      .map((t) => ({
        id: t.id,
        kind: kindOf(t),
        first: t.effort.baselineAgentHours || (estimates.get(t.id) ?? null),
        size: t.effort.size,
        hours: t.effort.agentHours ?? null,
        ...plannedBefore(t.effort.basis),
      }));
    const counted = open.some((s) => 'planned' in s);
    return { project, open: open.length, counted, ...propose(project, open, measured, sizeOf) };
  });
  const body = { version: 3, at, commits, samples: measured.length, projects };
  return { ...body, digest: createHash('sha256').update(JSON.stringify(body)).digest('hex') };
}

/** The proposal in words. @param {Pick<ReturnType<typeof make>, 'at' | 'samples' | 'projects'>} p @param {typeof WORDS.en | typeof WORDS.it} w */
export function textOf(p, w) {
  const out = [w.head(p.at.slice(0, 10), p.samples)];
  for (const { project, before, after, few, lines } of p.projects) {
    out.push(w.project(project, before, after));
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
      out.push(`- ${w.line(kind, n, old, hours)} ${samples}`);
    }
    if (few) out.push(`- ${w.few}: ${few}`);
  }
  return out.join('\n');
}

/** Whether the live index in service reads the old figure from the basis. @param {string} index */
export function saysBefore(index) {
  const ix = new DatabaseSync(index, { readOnly: true });
  try {
    const columns = ix.prepare('PRAGMA table_info(step_hours)').all();
    return columns.some((c) => c['name'] === 'hours_before');
  } finally {
    ix.close();
  }
}

/**
 * @param {string} repo @param {ReturnType<typeof make>} p @param {string} by @param {boolean} ownerSaidYes
 * @param {string} [project]
 */
export function write(repo, p, by, ownerSaidYes, project = projectOf(repo)) {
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
      basis: `${firstOnly(e.basis.trim()).slice(0, 1999 - said.length)} ${said}`,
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

/** The commit of each project's main that the live index holds. @param {string} clones @returns {Record<string, string>} */
export function newestMains(clones) {
  const names = readdirSync(clones)
    .filter((n) => n.endsWith('.git'))
    .map((n) => n.replace('.git', ''))
    .sort();
  if (!names.length) throw Error('The live index has no clone.');
  const main = (/** @type {string} */ n) =>
    git(join(clones, `${n}.git`), ['rev-parse', '--verify', 'refs/heads/main^{commit}']).trim();
  return Object.fromEntries(names.map((n) => [n, main(n)]));
}
