/**
 * F-256-T14: reads each project's rules and what stands behind each, at the commit of its main in the live index's
 * clones. The rules, their ids and their answers are read by the harness's own tools/check-rules.mjs (its types are in
 * tools/check-rules.d.mts and tools/procedures.d.mts), so the page and the check cannot differ; whether a check holds is for the project's CI,
 * which runs it. Nothing runs here. What cannot be read says why. Plain TypeScript.
 */
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { enforced, type RuleAnswer } from '../tools/check-rules.mjs';
import { procedureAnswers } from '../tools/procedures.mjs';
import { gitCommandEnv } from './coding-job.ts';
import type { KeeperProject } from './keeper.ts';
import {
  BEHIND,
  type Behind,
  type BehindCounts,
  type ProcedureCounts,
  type ProjectRules,
  type RuleLine,
  type RulesMapView,
} from './rules-view.ts';
import type { LiveIndexHealthView, ProjectHealth } from './workshop-health.ts';

const MAX_BYTES = 64 * 1024 * 1024;
const NAME = /^[a-z][a-z0-9-]{0,39}$/;
const OWN = 'docs/rules-enforced.json';
const SHARED = 'tools/rules-enforced.json';
/** The procedure pages the harness's check reads when a project names none. */
const PAGES = ['docs/BACKLOG-RULES.md', 'docs/backlog/*.md', 'docs/agents/*.md'];

/** The first line of a page a tool writes, as the harness's check reads it. */
const WRITTEN_BY = /^<!--\s*(?:generated|written) by `?([\w./-]+\.m?[jt]s)\b/i;

type Read = Pick<Extract<ProjectRules, { commit: string }>, 'commit' | 'counts' | 'rules' | 'procedures'>;

const behindOf = (a: RuleAnswer | undefined): { by: Behind; behind: string } => {
  const by = BEHIND.find((b) => b === a?.by) ?? 'none';
  const said = { check: a?.check, judgement: a?.who, open: a?.step, text: a?.why, none: '' }[by];
  return { by, behind: typeof said === 'string' ? said : '' };
};
const count = (list: readonly { by: Behind }[]): BehindCounts =>
  Object.fromEntries(BEHIND.map((by) => [by, list.filter((x) => x.by === by).length])) as BehindCounts;

/** Each file of a commit, in one Git call: a call for each page of twelve projects took longer than a request may. */
async function readFiles(clone: string, commit: string, paths: readonly string[]): Promise<Map<string, string>> {
  const out = await new Promise<Buffer>((done, fail) => {
    const options = { encoding: 'buffer', env: gitCommandEnv(), timeout: 20_000, maxBuffer: MAX_BYTES } as const;
    const child = execFile('git', ['--git-dir', clone, 'cat-file', '--batch'], options, (e, text) =>
      e ? fail(e) : done(text),
    );
    child.stdin?.on('error', fail);
    child.stdin?.end(paths.map((p) => `${commit}:${p}\n`).join(''));
  });
  const files = new Map<string, string>();
  let at = 0;
  for (const path of paths) {
    const end = out.indexOf('\n', at);
    const size = Number(/^[0-9a-f]+ blob (\d+)$/.exec(out.toString('utf8', at, end))?.[1] ?? NaN);
    if (Number.isNaN(size)) throw new Error(`${path} on main cannot be read.`);
    files.set(path, out.toString('utf8', end + 1, end + 1 + size));
    at = end + size + 2;
  }
  return files;
}

async function readProject(git: (...args: string[]) => Promise<string>, clone: string, commit: string): Promise<Read> {
  const show = (path: string) => git('show', `${commit}:${path}`);
  const json = async (path: string) => {
    try {
      const value = JSON.parse(await show(path)) as unknown;
      if (value && typeof value === 'object') return value as Record<string, unknown>;
    } catch {
      // said below
    }
    throw new Error(`${path} on main is missing or is not JSON.`);
  };
  const shared = await json(SHARED);
  // Missing or broken: said, not counted as no answers. `notRunning`: the harness answers with a check that does not run
  // in this project yet, by the step that will run it; that is open, never checked.
  const waits = ((await json(OWN))['notRunning'] ?? {}) as Record<string, string>;
  const here = (id: string, a: RuleAnswer | undefined) =>
    behindOf(Object.hasOwn(waits, id) ? { by: 'open', step: waits[id] } : a);
  const paths = (await git('ls-tree', '-r', '-z', '--name-only', commit)).split('\0');
  const stamp = paths.includes('.harness.json') ? await json('.harness.json') : {};
  const cfg = stamp['rules'] as { agents?: string; procedures?: string[] } | undefined;
  const agents = cfg?.agents ?? 'AGENTS.md';
  const shapes = (cfg?.procedures ?? PAGES).map((p) => p.split('*'));
  const pages = paths.filter((p) =>
    shapes.some(([start = '', end]) =>
      end === undefined
        ? p === start
        : p.startsWith(start) && p.endsWith(end) && !p.slice(start.length, -end.length).includes('/'),
    ),
  );
  if (!paths.includes(agents)) throw new Error(`${agents} is not on main.`);
  // The pages the harness's tool reads, in a folder of their own: a bare clone has no files.
  const root = await mkdtemp(join(tmpdir(), 'nerv-rules-'));
  let list: ReturnType<typeof enforced>['list'];
  let procedures: ProcedureCounts | null = null;
  try {
    const wanted = paths.filter(
      (p) => pages.includes(p) || p === agents || p.startsWith('docs/agents/areas') || p === OWN || p === SHARED,
    );
    for (const [path, text] of await readFiles(clone, commit, wanted)) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), text);
    }
    ({ list } = enforced(root, stamp, agents));
    if (shared['procedures']) {
      // As the check: the rule pages have answers of their own; the notes of one release and a page its tool writes hold
      // no lasting instruction.
      const lasting: string[] = [];
      for (const p of pages) {
        if (p === agents || p.startsWith('docs/apply/') || /^docs\/agents\/areas([^/]*|\/.*)\.md$/.test(p)) continue;
        const tool = WRITTEN_BY.exec(await readFile(join(root, p), 'utf8'))?.[1];
        if (tool && paths.includes(tool) && (await show(tool)).includes(p)) continue;
        lasting.push(p);
      }
      // The folder here has the pages alone: whether a check's tool is in the project, its commit says.
      const { list: said } = procedureAnswers(root, lasting, { has: (tool) => paths.includes(tool) });
      // An answer whose tool is not there is no check; a step that `notRunning` names says more than that.
      const away = said.filter((l) => l.away && !Object.hasOwn(waits, l.id));
      procedures = count(said.filter((l) => !away.includes(l)).map((l) => here(l.id, l.entry)));
      if (away.length) procedures.away = away.length;
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
  if (!list.length) throw new Error(`${agents} on main holds no rule NERV can read.`);
  // A rule written in two pages is one rule, as the tool counts it.
  const rules = [...new Map([...list].reverse().map((r) => [r.id, r])).values()]
    .reverse()
    .map(({ id, file, rule, entry }): RuleLine => ({ id, file, rule, ...here(id, entry) }));
  return {
    commit,
    counts: count(rules),
    rules,
    procedures,
  };
}

/** The last reading of each clone: a commit never changes, so it is read once. */
const kept = new Map<string, Read>();

async function readClone(clones: string | undefined, repo: string): Promise<Read | { unread: string }> {
  if (!clones || !NAME.test(repo)) return { unread: 'This base has no clones of the live index.' };
  const clone = join(clones, `${repo}.git`);
  const git = async (...args: string[]) => {
    const options = { encoding: 'utf8', env: gitCommandEnv(), timeout: 20_000, maxBuffer: MAX_BYTES } as const;
    return (await promisify(execFile)('git', ['--git-dir', clone, ...args], options)).stdout;
  };
  let commit: string;
  try {
    commit = (await git('rev-parse', '--verify', 'refs/heads/main^{commit}')).trim();
  } catch {
    return { unread: "The live index's clone of this project cannot be read." };
  }
  const last = kept.get(clone);
  if (last?.commit === commit) return last;
  try {
    const read = await readProject(git, clone, commit);
    kept.set(clone, read);
    return read;
  } catch (e) {
    return { unread: (e instanceof Error ? e.message : String(e)).split('\n')[0]!.slice(0, 200) };
  }
}

const ciOf = (p: ProjectHealth): ProjectRules['ci'] => {
  const ci = p.activities?.find((a) => a.kind === 'ci');
  return ci ? { state: ci.state, last: ci.last, evidence: ci.evidence } : null;
};

/** Every project of the live index, then those only NERV knows (`known`), each with its rules or why it was not read. */
export async function readRulesMap(from: {
  health: LiveIndexHealthView;
  known: readonly string[];
  clones: string | undefined;
  /** The keepers' looks (F-256-T12); null: there are none, so no line is green; omitted: the findings are not asked for. */
  keepers?: readonly KeeperProject[] | null;
}): Promise<RulesMapView> {
  const { health, known, clones, keepers } = from;
  if (health.state !== 'ready') return health;
  const projects: ProjectRules[] = [];
  const keeper = (repo: string): Pick<ProjectRules, 'keeper'> => {
    if (keepers === undefined) return {};
    const look = keepers?.find((k) => k.project === repo);
    if (!look) return { keeper: null };
    const findings = look.findings.map(({ kind, what, clears, since }) => ({ kind, what, clears, since }));
    return { keeper: { state: look.state, findings } };
  };
  // One after another: each starts a few short git calls.
  for (const p of health.projects)
    projects.push({
      repo: p.repo,
      readAt: p.readAt ?? null,
      ci: ciOf(p),
      ...keeper(p.repo),
      ...(await readClone(clones, p.repo)),
    });
  for (const repo of known)
    if (!projects.some((p) => p.repo === repo))
      projects.push({
        repo,
        readAt: null,
        ci: null,
        ...keeper(repo),
        unread: 'The live index does not know this project.',
      });
  return { state: 'ready', projects };
}
