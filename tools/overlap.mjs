#!/usr/bin/env node
// F-129-T01: check:overlap (owner 2026-12-07 chose "show neighbours"). Each open step added or reworded since the base
// (origin/main, or --base REF; --all: every open step) is compared with every open step by the words of its title, goal
// and acceptance (stop words removed, TF-IDF cosine). Its 3 nearest open steps are shown to read; it fails only on a
// near-copy (at or above overlap.threshold in .harness.json, default 0.6) that no `relates` note settles, and on a step
// that `supersedes` one still open. Measured on a real backlog, a duplicate written in other words ranked 1st to 3rd
// among its step's neighbours while scoring below the look-alikes a fixed threshold would flag. new.mjs shows the same
// neighbours when it writes a step (F-129-T02).
// Across repositories (F-173-T19): in a solution, the open steps of the other repositories are read, by title, from the
// coordinator's live index (overlap.index in .harness.json: a backlog-index sqlite file, also from `~/`), and the check says when it is
// not there. The coordinator's cross-project audit also looks (docs/backlog/review.md, "Overlapping plans").
import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const NEIGHBOURS = 3;
const CLOSED = ['verified', 'closed'];
const STOP = new Set(
  (
    'the and for with that this from into onto over each every one its it is are was were be been not no nor but or ' +
    'a an of to in on at by as so if then than when what which who whom how why all any both more most some such own ' +
    'same other only can will just should now step steps also per via out up their there they them these those has ' +
    'have had does did done use uses used new owner agent'
  ).split(' '),
);
const words = (s) =>
  s
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 2 && !STOP.has(w) && !/^\d+$/.test(w))
    .map((w) => (w.length > 4 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w));
export const stepText = (s) => [s.title, s.goal, ...(Array.isArray(s.acceptance) ? s.acceptance : [])].join(' ');

/** The project's settings and every step in its tasks folder. */
export function load(root) {
  const at = (p) => new URL(p, root);
  const harness = existsSync(at('.harness.json')) ? JSON.parse(readFileSync(at('.harness.json'), 'utf8')) : {};
  const tasksDir = String(harness.workItems?.tasks ?? 'docs/work/tasks').replace(/\/+$/, '');
  const given = harness.overlap?.threshold;
  const dir = at(`${tasksDir}/`);
  const skipped = [];
  const steps = [];
  if (existsSync(dir))
    for (const f of readdirSync(dir).filter((f) => /^[BF]-\d{3}-T\d{2}\.json$/.test(f)))
      try {
        steps.push(JSON.parse(readFileSync(new URL(f, dir), 'utf8')));
      } catch {
        skipped.push(f); // check:work reports it
      }
  return {
    tasksDir,
    steps,
    skipped,
    threshold: typeof given === 'number' && given > 0 && given <= 1 ? given : 0.6,
    own: harness.solution?.id ?? null,
    index: typeof harness.overlap?.index === 'string' ? harness.overlap.index : null,
  };
}

/** This repository's name in the index: the one its origin ends with; null when the index has none. */
function ownName(root, repos) {
  try {
    const url = execFileSync('git', ['remote', 'get-url', 'origin'], {
      cwd: fileURLToPath(root),
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: 1024 * 1024,
    });
    const name = url
      .trim()
      .replace(/\.git$/, '')
      .split(/[/:]/)
      .at(-1)
      .toLowerCase();
    return repos.has(name) ? name : null;
  } catch {
    return null;
  }
}

/**
 * F-173-T19: the open steps of the solution's other repositories, from the coordinator's live index (a backlog-index
 * sqlite file named by overlap.index). The index holds titles only. A project outside a solution reads nothing and says
 * nothing; inside one, a missing index is said, never a failure.
 */
async function otherRepositories(root, named, index) {
  if (!named && !index) return { steps: [] };
  if (!index) return { steps: [], note: 'overlap.index in .harness.json is not set' };
  const file = index.startsWith('~/') ? join(homedir(), index.slice(2)) : fileURLToPath(new URL(index, root));
  if (!existsSync(file)) return { steps: [], note: `the coordinator's index is not at ${index}` };
  try {
    const { DatabaseSync } = await import('node:sqlite');
    const d = new DatabaseSync(file, { readOnly: true });
    try {
      const rows = d.prepare('SELECT repo, id, parent, title, status FROM steps').all();
      const own = named ?? ownName(root, new Set(rows.map((r) => r.repo)));
      if (!own)
        return { steps: [], note: 'the index does not name this repository (set solution.id in .harness.json)' };
      const steps = rows
        .filter((r) => r.repo !== own && !CLOSED.includes(r.status))
        .map((r) => ({ id: `${r.repo}:${r.id}`, parent: `${r.repo}:${r.parent}`, title: r.title, status: r.status }));
      return { steps };
    } finally {
      d.close();
    }
  } catch (e) {
    return { steps: [], note: `the coordinator's index at ${index} cannot be read (${e.message})` };
  }
}

/**
 * The open steps nearest each of `subjects` (steps, open or about to be written), most alike first, leaving out pairs a
 * relates note settles and steps written from one template about different subjects.
 */
export function neighbours(steps, subjects) {
  const open = steps.filter((s) => !CLOSED.includes(s.status));
  const pool = [...open, ...subjects.filter((s) => !open.some((o) => o.id === s.id))];
  // TF-IDF vectors, normalised: a word every step uses weighs little, a rare shared word much.
  const docs = new Map(pool.map((s) => [s.id, words(stepText(s))]));
  const df = new Map();
  for (const d of docs.values()) for (const w of new Set(d)) df.set(w, (df.get(w) ?? 0) + 1);
  const vectors = new Map();
  for (const [id, d] of docs) {
    const tf = new Map();
    for (const w of d) tf.set(w, (tf.get(w) ?? 0) + 1);
    const v = new Map([...tf].map(([w, n]) => [w, (1 + Math.log(n)) * Math.log((pool.length + 1) / df.get(w))]));
    const norm = Math.hypot(...v.values()) || 1;
    for (const [w, x] of v) v.set(w, x / norm);
    vectors.set(id, v);
  }
  const similarity = (a, b) => {
    let sum = 0;
    for (const [w, x] of vectors.get(a)) sum += x * (vectors.get(b).get(w) ?? 0);
    return sum;
  };
  // Steps written from one template name different subjects ("Record the evidence of F-007-T05" and "... of
  // F-012-T05"): when both name other records, steps or PRs and share none, they are about different things.
  const refs = (s) => {
    const own = new Set([s.id, s.parent]);
    return new Set((stepText(s).match(/\b[BF]-\d{3}(?:-T\d{2})?\b|#\d+/g) ?? []).filter((r) => !own.has(r)));
  };
  const differentSubjects = (a, b) => {
    const [x, y] = [refs(a), refs(b)];
    return x.size > 0 && y.size > 0 && ![...x].some((r) => y.has(r));
  };
  const settled = (a, b) =>
    (a.relates ?? []).some((r) => r.step === b.id) || (b.relates ?? []).some((r) => r.step === a.id);
  return new Map(
    subjects.map((a) => [
      a.id,
      open
        .filter((b) => b.id !== a.id && !settled(a, b) && !differentSubjects(a, b))
        .map((b) => ({ step: b, score: similarity(a.id, b.id) }))
        .filter(({ score }) => score > 0)
        .sort((x, y) => y.score - x.score || x.step.id.localeCompare(y.step.id)),
    ]),
  );
}

// F-173-T21 (AGENTS, "Script first"): the package scripts, tools, skills and agents nearest to what a new step or record
// asks, to read before somebody writes another: how much of what is asked, by its words, the tool says of itself. A rare
// word counts, a common one hardly. EXISTING is the share worth reading.
const EXISTING = 0.35;
export function existingTools(root, text) {
  const list = (dir) => (existsSync(join(root, dir)) ? readdirSync(join(root, dir)) : []);
  const read = (path) => (existsSync(join(root, path)) ? readFileSync(join(root, path), 'utf8') : '');
  const about = new Map();
  for (const f of list('tools').filter((f) => /\.m?js$/.test(f) && !/^test-|-fixture\.|-fixtures\./.test(f)))
    about.set(
      `tools/${f}`,
      read(`tools/${f}`)
        .replace(/^#!.*\n/, '')
        .match(/^(?:\/\/.*\n)+/)?.[0]
        .replace(/^\/\/ ?/gm, '') ?? '',
    );
  const described = (file) => /^description:\s*(.+)$/m.exec(read(file))?.[1] ?? '';
  for (const dir of ['skills', '.claude/skills'])
    for (const f of list(dir))
      if (read(`${dir}/${f}/SKILL.md`)) about.set(`${dir}/${f}/SKILL.md`, described(`${dir}/${f}/SKILL.md`));
  for (const f of list('.claude/agents').filter((f) => f.endsWith('.md')))
    about.set(`.claude/agents/${f}`, described(`.claude/agents/${f}`));
  // a script that only starts one of these tools is that tool: its name helps to find it
  for (const [name, command] of Object.entries(JSON.parse(read('package.json') || '{}').scripts ?? {})) {
    const tool = [...about.keys()].find((path) => command.includes(path));
    if (tool) about.set(tool, `${name} ${about.get(tool)}`);
    else about.set(`npm run ${name}`, command);
  }
  const said = new Map([...about].map(([id, what]) => [id, new Set(words(`${id} ${what.slice(0, 250)}`))]));
  const asked = [...new Set(words(text))];
  const rare = (w) => Math.log((said.size + 1) / ([...said.values()].filter((d) => d.has(w)).length + 1));
  const all = asked.reduce((n, w) => n + rare(w), 0) || 1;
  return [...said]
    .map(([name, d]) => ({ name, shared: asked.filter((w) => d.has(w)) }))
    .map(({ name, shared }) => ({ name, shared, score: shared.reduce((n, w) => n + rare(w), 0) / all }))
    .filter(({ shared, score }) => shared.length > 1 && score >= EXISTING)
    .sort((x, y) => y.score - x.score || x.name.localeCompare(y.name))
    .slice(0, NEIGHBOURS)
    .map(({ name, score }) => ({ name, score, about: about.get(name).trim().replace(/\s+/g, ' ').slice(0, 100) }));
}
export function showExisting(root, args) {
  const said = args.filter((_, i) => ['--title', '--goal'].includes(args[i - 1])).join(' ');
  const near = existingTools(root, said);
  if (!near.length) return;
  console.log('Scripts, skills and agents that may already do this (read them before you write another):');
  for (const { name, about } of near) console.log(`  ${name}  ${about}`);
}

/** Steps added or reworded (title, goal or acceptance) since `base`; null when the base cannot be read. */
function changedSince(root, base, tasksDir, byId) {
  const cwd = fileURLToPath(root);
  // B-188: past Node's 1 MiB default; a read that still overflows fails, never reads as missing
  const git = (...a) =>
    execFileSync('git', a, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: 256 * 1024 * 1024,
    });
  const tooLarge = (e, what) => {
    if (e.code === 'ENOBUFS') throw Error(`${what}: the output is over 256 MiB, too large to read`);
  };
  let out;
  try {
    out = git('diff', '--name-only', `${base}...HEAD`, '--', tasksDir);
  } catch (e) {
    tooLarge(e, `git diff ${base}...HEAD`);
    return null;
  }
  const before = (id) => {
    try {
      return stepText(JSON.parse(git('show', `${base}:${tasksDir}/${id}.json`)));
    } catch (e) {
      tooLarge(e, `git show ${base}:${tasksDir}/${id}.json`);
      return null;
    }
  };
  return new Set(
    out
      .split('\n')
      .map((p) => /([BF]-\d{3}-T\d{2})\.json$/.exec(p)?.[1])
      .filter((id) => id && byId.has(id) && before(id) !== stepText(byId.get(id))),
  );
}

export async function check(root, { all = false, base = 'origin/main' } = {}) {
  const loaded = load(root);
  const { tasksDir, skipped, threshold } = loaded;
  const other = await otherRepositories(root, loaded.own, loaded.index);
  const byId = new Map(loaded.steps.map((s) => [s.id, s]));
  const steps = loaded.steps;
  const open = loaded.steps.filter((s) => !CLOSED.includes(s.status));
  const lines = [],
    findings = [];
  for (const f of skipped) lines.push(`check:overlap: ${f} is not valid JSON; skipped (check:work reports it).`);
  if (other.note) lines.push(`check:overlap: other repositories' backlogs are not read: ${other.note}.`);
  let changed = null;
  if (!all) {
    changed = changedSince(root, base, tasksDir, byId);
    // Without the base this branch's steps cannot be told from the backlog's: warn and pass, never fail every PR.
    if (!changed)
      return {
        ok: true,
        lines: [
          ...lines,
          `check:overlap: ${base} is not readable here: fetch it (CI: fetch-depth 0) to check this branch's steps, or run --all.`,
        ],
      };
  }
  const NOTE = '({ "step": "...", "kind": "overlaps" | "supersedes" | "contradicts" | "distinct", "why": "..." })';
  const subjects = open.filter((s) => !changed || changed.has(s.id));
  const near = neighbours(loaded.steps, subjects);
  // The index holds titles only: those steps are compared with the subject's title alone, never its goal and acceptance.
  if (other.steps.length) {
    const titled = (s) => ({ ...s, goal: '', acceptance: [] });
    const far = neighbours([...other.steps, ...open.map(titled)], subjects.map(titled));
    for (const a of subjects)
      near.set(
        a.id,
        [...near.get(a.id), ...far.get(a.id).filter(({ step }) => step.id.includes(':'))].sort(
          (x, y) => y.score - x.score || x.step.id.localeCompare(y.step.id),
        ),
      );
  }
  const reported = new Set();
  for (const a of subjects) {
    const list = near.get(a.id);
    if (changed && list.length) {
      lines.push(`check:overlap: ${a.id} "${a.title}": its nearest open steps; read them before going on:`);
      for (const { step: b, score } of list.slice(0, NEIGHBOURS))
        lines.push(`  ${b.id}  ${score.toFixed(2)}  ${b.title}`);
    }
    for (const { step: b, score } of list) {
      const key = [a.id, b.id].sort().join(' and ');
      if (score < threshold || reported.has(key)) continue;
      reported.add(key);
      findings.push(`${key} look alike (${score.toFixed(2)}): merge them, or add to either a relates note ${NOTE}.`);
    }
  }
  for (const s of steps)
    for (const r of s.relates ?? []) {
      const other = byId.get(r.step);
      if (r.kind !== 'supersedes' || !other || CLOSED.includes(other.status)) continue;
      if (changed && !changed.has(s.id) && !changed.has(other.id)) continue;
      findings.push(`${s.id} supersedes ${other.id}, still open: close it or rewrite it in the same change.`);
    }
  for (const f of findings) lines.push(`check:overlap: ${f}`);
  if (!findings.length)
    lines.push(
      `check:overlap: no unsettled near-copies among ${open.length} open step(s) (threshold ${threshold}${changed ? `, ${changed.size} added or reworded since ${base}` : ''}).`,
    );
  return { ok: !findings.length, lines };
}

const isMain = () => {
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1] ?? '');
  } catch {
    return false;
  }
};
if (isMain()) {
  const args = process.argv.slice(2);
  const at = args.indexOf('--base');
  const r = await check(new URL('../', import.meta.url), {
    all: args.includes('--all'),
    base: at >= 0 ? args[at + 1] : 'origin/main',
  });
  for (const l of r.lines) console.log(l);
  process.exit(r.ok ? 0 : 1);
}
