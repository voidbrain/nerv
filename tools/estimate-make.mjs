// @ts-check
// F-258-T10: the new hours of every project as the estimator's two tools make, say and write them: tools/estimate-proposal.mjs
// for a person, tools/estimate-weekly.mjs for NERV once a week.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { MOST_CHANGED } from '../src/hours-doubts.ts';
import { isOwnersStep, liveClaim } from '../src/live-index.ts';
import { isRise, propose } from '../src/new-hours.ts';
import { shippedSteps } from '../src/queues.ts';
import { readTaken, unreadPr, waitingJobCards } from '../src/step-taken.ts';
import {
  dayOf,
  firstEstimates,
  git,
  hoursBeforeCounted,
  kindOf,
  measure,
  projectOf,
  readEvidence,
  sizeOf,
  tasksAt,
  TASKS,
  writeChecked,
} from './step-evidence.mjs';

/** Where the reviews of written proposals are kept in a project. */
const REVIEWS = 'docs/work/hours-reviews';
/** What the weekly pull request leaves in a project. */
export const PROOF = 'docs/work/hours-proposal.json';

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
    wrote: (/** @type {number} */ n, /** @type {number} */ left, /** @type {number} */ taken) =>
      `${n} step files were written; ${left} left as they are: changed since, or waiting for the owner; ${taken} in work: a later proposal takes them.`,
    waiting: 'More hours than planned, left out: they wait for the owner, who says yes or no.',
    rise: (/** @type {string} */ id, /** @type {number} */ from, /** @type {number} */ to) =>
      `- ${id}: ${from} h to ${to} h`,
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
    wrote: (/** @type {number} */ n, /** @type {number} */ left, /** @type {number} */ taken) =>
      `Scritti ${n} file di passi; ${left} lasciati come sono: cambiati nel frattempo, o in attesa del proprietario; ${taken} in corso: li prende una proposta successiva.`,
    waiting: 'Più ore del previsto, lasciate fuori: attendono il proprietario, che dice sì o no.',
    rise: (/** @type {string} */ id, /** @type {number} */ from, /** @type {number} */ to) =>
      `- ${id}: da ${from} h a ${to} h`,
  },
};

/**
 * Whether hours of closed steps were written in a project before, from what each write leaves there: the sentence in a
 * step's basis may be a copy.
 * @param {string} clone @param {string} commit @param {string} project
 */
function wroteBefore(clone, commit, project) {
  const files = git(clone, ['ls-tree', '--name-only', commit, `${REVIEWS}/`, PROOF]).split('\n');
  return files.some((file) => {
    if (!file.endsWith('.json')) return false;
    try {
      return JSON.parse(git(clone, ['show', `${commit}:${file}`]))?.project === project;
    } catch {
      return false; // a broken file proves nothing: a person starts
    }
  });
}

/** For the reader of a basis: of the new hours a step got week after week, the first says what it was planned with; the last is written anew. @param {string} basis */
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
    const counted = wroteBefore(clone, commit, project);
    return {
      project,
      tasks,
      counted,
      estimates: tasks.length ? firstEstimates(clone, commit) : new Map(),
      planned: counted ? hoursBeforeCounted(clone, commit, [REVIEWS, PROOF]) : new Map(),
    };
  });
  const measured = read.flatMap(({ project, tasks, estimates }) =>
    measure(project, tasks, estimates, evidence).flatMap(({ task, estimate, actual }) =>
      actual.known && estimate ? [{ project, kind: kindOf(task), estimate, workingHours: actual.workingHours }] : [],
    ),
  );
  const projects = read.map(({ project, tasks, estimates, counted, planned }) => {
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
        planned: planned.get(t.id),
      }));
    return { project, open: open.length, counted, ...propose(project, open, measured, sizeOf) };
  });
  const body = { version: 4, at, commits, samples: measured.length, projects };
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

/**
 * When the live index last brought each clone up to date; null when it does not say.
 * @param {string} index @param {string[]} projects @returns {Record<string, string | null>}
 */
export function fetchedAt(index, projects) {
  const ix = new DatabaseSync(index, { readOnly: true });
  try {
    const known = ix.prepare("SELECT 1 FROM sqlite_master WHERE name = 'fetches'").get()
      ? ix.prepare('SELECT repo, fetched_at FROM fetches').all()
      : [];
    const at = new Map(known.map((r) => [String(r['repo']), r['fetched_at']]));
    const time = (/** @type {unknown} */ v) => (typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? v : null);
    return Object.fromEntries(projects.map((p) => [p, time(at.get(p))]));
  } finally {
    ix.close();
  }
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
 * The review of this proposal, when it stands: of the same proposal, by somebody else, and with what he found.
 * @param {string} file @param {ReturnType<typeof make>} p @param {string} writer
 * @returns {{ proposal: string, reader: string, at: string, verdict: string, findings: string[], largest?: Record<string, number[]> }}
 */
export function reviewOf(file, p, writer) {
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
 * The steps of a project that somebody is on, as the queues see it (src/step-taken.ts): a coding run without an end, one
 * whose pull request waits for the owner's yes, a live claim, an open pull request. Rejects when GitHub is not read.
 * @param {string} project @param {string} db @returns {Promise<(id: string) => boolean>}
 */
export async function inWork(project, db) {
  const now = new Date();
  const nerv = new DatabaseSync(db, { readOnly: true });
  /** @type {Set<string>} */
  const here = new Set();
  try {
    const runs = nerv.prepare('SELECT step_id FROM coding_runs WHERE repo_id = ? AND ended IS NULL').all(project);
    for (const r of runs) here.add(`${project}:${r['step_id']}`);
    if (nerv.prepare("SELECT 1 FROM sqlite_master WHERE name = 'approvals'").get())
      for (const step of waitingJobCards(nerv, now).keys()) here.add(step);
  } finally {
    nerv.close();
  }
  const taken = await readTaken(project);
  return (id) => {
    const step = `${project}:${id}`;
    return (
      here.has(step) ||
      liveClaim(taken.claims.get(step) ?? null, now) ||
      shippedSteps([step], taken.prs).has(step) ||
      unreadPr(step, taken) !== undefined
    );
  };
}

/**
 * `review` is null only for the weekly run: its hours land in a pull request that nobody read yet, so no review is kept
 * and a change that a review must name is refused.
 * @param {string} repo @param {ReturnType<typeof make>} p
 * @param {{ review: ReturnType<typeof reviewOf> | null, writer: string, ownerSaidYes: boolean, taken: (id: string) => boolean, project?: string }} o
 */
export function write(repo, p, { review, writer, ownerSaidYes, taken, project = projectOf(repo) }) {
  const own = p.projects.find((x) => x.project === project);
  if (!own) throw Error(`The proposal says nothing of ${project}.`);
  /** The hours that go down and up in what is written: a rise that waits, or a step that moved, is in neither. */
  let less = 0;
  let more = 0;
  /** Steps somebody is on, and what their hours would have changed: the review may have counted them. */
  let inHand = 0;
  let later = 0;
  /** @type {Map<string, string>} */
  const texts = new Map();
  /** The rises left out for the owner, to be named in the review and to the person who writes. */
  const waiting = /** @type {ReturnType<typeof waitingOf>[]} */ ([]);
  for (const l of own.lines) {
    const file = join(repo, TASKS, `${l.id}.json`);
    if (!existsSync(file)) continue;
    const task = JSON.parse(readFileSync(file, 'utf8'));
    const e = task.effort;
    if (!['planned', 'ready'].includes(task.status) || (e.agentHours ?? null) !== l.old) continue;
    if (isRise(l) && !ownerSaidYes) {
      waiting.push(waitingOf(l));
      continue;
    }
    if (taken(l.id)) {
      inHand += 1;
      later += l.new - (l.old ?? 0);
      continue;
    }
    less += Math.max(0, (l.old ?? 0) - l.new);
    more += Math.max(0, l.new - (l.old ?? 0));
    const where = l.from === 'project' ? 'of this project' : 'of all projects';
    // The live index knows hours of this kind by the first words.
    const said = `New hours from closed steps ${p.at.slice(0, 10)}: ${l.samples} ${l.kind} steps ${where}, ${l.size}; ${l.old ?? 'no'} h before, checked by ${review?.reader ?? 'the review of its pull request'}.`;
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
  const { before } = own;
  const round = (/** @type {number} */ h) => Math.round(h * 100) / 100;
  [less, more] = [round(less), round(more)];
  const after = round(before - less + more);
  const named = review?.largest?.[project];
  // Both ways count: a rise does not make up for a cut.
  if (less + more > before * MOST_CHANGED && !(named?.[0] === before && [after, round(after + later)].includes(named[1] ?? NaN)))
    throw Error(
      `${project} would go from ${before} h to ${after} h (${less} h less, ${more} h more), more than a quarter: the review must name both figures.`,
    );
  const wrote = texts.size;
  if (wrote && review) {
    const kept = join(repo, REVIEWS, `${p.digest.slice(0, 12)}.json`);
    mkdirSync(dirname(kept), { recursive: true });
    texts.set(kept, `${JSON.stringify({ ...review, writer, project, before, after, less, more, waiting }, null, 2)}\n`);
  }
  writeChecked(repo, texts);
  return { wrote, left: own.lines.length - wrote - inHand, taken: inHand, waiting };
}

/** A rise that waits for the owner: the step, and its hours before and after. @param {Pick<import('../src/new-hours.ts').NewHours, 'id' | 'old' | 'planned' | 'new'>} l */
export function waitingOf(l) {
  return { id: l.id, from: l.old ?? l.planned ?? 0, to: l.new };
}

/** The rises left out, in words: none, no lines. @param {ReturnType<typeof waitingOf>[]} rises @param {typeof WORDS.en | typeof WORDS.it} w */
export const risesText = (rises, w) => (rises.length ? [w.waiting, ...rises.map((r) => w.rise(r.id, r.from, r.to))] : []);

/** The rises of a project's proposal, which wait for the owner. @param {import('../src/new-hours.ts').NewHours[]} lines */
export const risesOf = (lines) => lines.filter(isRise).map(waitingOf);

/** The commit of each project's main that the live index holds. @param {string} clones @param {string} index @returns {Record<string, string>} */
export function newestMains(clones, index) {
  const names = readdirSync(clones)
    .filter((n) => n.endsWith('.git'))
    .map((n) => n.replace('.git', ''))
    .sort();
  if (!names.length) throw Error('The live index has no clone.');
  const lost = counted(index).filter((n) => !names.includes(n));
  if (lost.length) throw Error(`The live index counts these projects and has no clone of them: ${lost.join(', ')}.`);
  const main = (/** @type {string} */ n) =>
    git(join(clones, `${n}.git`), ['rev-parse', '--verify', 'refs/heads/main^{commit}']).trim();
  return Object.fromEntries(names.map((n) => [n, main(n)]));
}
