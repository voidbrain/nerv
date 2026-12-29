/**
 * F-256-T12: where the keeper's look reads, all without a model: the live index (`project_health`) and its clones of
 * every project's main, one GitHub request a project for the open pull requests, the finished folders on this Mac,
 * and at night the count of the coding jobs. What fails is a reading that says so. Plain TypeScript.
 */
import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { gitCommandEnv } from './coding-job.ts';
import { finishedFolders } from './finished-folders.ts';
import type { GitFolder } from './git-panel.ts';
import {
  frictionReading,
  healthReadings,
  idlePrReading,
  indexOld,
  indexUnread,
  type ProjectReadings,
  type Reading,
} from './keeper.ts';
import type { KeeperReaders } from './keeper-watch.ts';
import { ghLater, type GhRun } from './released-prerequisites.ts';
import { versionMark, type LiveIndexHealthView } from './workshop-health.ts';

const CLONES = join(homedir(), '.coordinator-index', 'clones');
const FRICTION = fileURLToPath(new URL('../tools/job-friction.mjs', import.meta.url));
const NAME = /^[a-z][a-z0-9-]{0,39}$/;
const VERSION = /^\d+\.\d+\.\d+$/;
const reason = (e: unknown) => (e instanceof Error ? e.message : String(e)).split('\n')[0]!.slice(0, 200);

async function inClone(clones: string, repo: string, ...args: string[]): Promise<string> {
  if (!NAME.test(repo)) throw new Error('The name of a repository is not valid.');
  const { stdout } = await promisify(execFile)('git', ['-C', join(clones, `${repo}.git`), ...args], {
    encoding: 'utf8',
    env: gitCommandEnv(),
    timeout: 20_000,
    maxBuffer: 64 * 1024 * 1024,
  });
  return stdout;
}

/** The commit of a project's main in the live index's clone; null when it cannot be read. */
export const mainOf = (clones: string, project: string): Promise<string | null> =>
  inClone(clones, project, 'rev-parse', '--verify', 'refs/heads/main^{commit}').then(
    (out) => out.trim(),
    () => null,
  );

/** Each file of a commit with the check sum of its content. */
async function files(clones: string, repo: string, commit: string): Promise<Map<string, string>> {
  const out = await inClone(clones, repo, 'ls-tree', '-r', '-z', commit);
  return new Map(
    out
      .split('\0')
      .filter(Boolean)
      .map((line) => {
        const tab = line.indexOf('\t');
        return [line.slice(tab + 1), line.slice(0, tab).split(' ')[2]!];
      }),
  );
}

/** What a project's .harness.json says: its harness's version, the template it comes from and the files copied. */
async function harnessOf(clones: string, project: string, main: string) {
  const stamp = JSON.parse(await inClone(clones, project, 'show', `${main}:.harness.json`)) as {
    version?: unknown;
    template?: { repo?: unknown };
    copied?: Record<string, unknown>;
  };
  const template = basename(String(stamp.template?.repo ?? ''));
  const version = String(stamp.version);
  if (!VERSION.test(version) || !NAME.test(template))
    throw new Error('.harness.json does not name its version and its template.');
  return { version, template, copied: Object.entries(stamp.copied ?? {}) };
}

async function harnessVersion(clones: string, project: string, main: string): Promise<Reading> {
  const { version, template } = await harnessOf(clones, project, main);
  const tags = (await inClone(clones, template, 'tag', '--list', 'v*', '--sort=-version:refname')).split('\n');
  const newest = tags.find((t) => VERSION.test(t.slice(1)))?.slice(1);
  if (!newest) return { unread: `The template ${template} has no released version here.` };
  if (versionMark(version, newest) !== 'behind') return { found: [] };
  const what = `The harness is ${version}; the newest is ${newest}.`;
  return { found: [{ subject: 'harness', what, clears: 'The project is reconciled with the newest harness.' }] };
}

async function copiedFiles(clones: string, project: string, main: string): Promise<Reading> {
  const { version, template, copied } = await harnessOf(clones, project, main);
  if (!copied.length) return { unread: '.harness.json names no copied file.' };
  const own = await files(clones, project, main);
  let source: Map<string, string>;
  try {
    source = await files(clones, template, `refs/tags/v${version}`);
  } catch {
    return { unread: `The template ${template} has no readable version ${version} here.` };
  }
  const changed = copied.filter(([path, from]) => !own.has(path) || own.get(path) !== source.get(String(from)));
  if (!changed.length) return { found: [] };
  const names = changed.map(([path]) => path);
  return {
    found: [
      {
        subject: 'copied',
        what: `${names.length} copied files are not the harness's: ${names.slice(0, 5).join(', ')}${names.length > 5 ? ', …' : ''}.`,
        clears: "Each is the harness's again, or a fork with its reason.",
      },
    ],
  };
}

async function openRules(clones: string, project: string, main: string): Promise<Reading> {
  let open = 0;
  for (const file of ['docs/rules-enforced.json', 'tools/rules-enforced.json']) {
    const n = (JSON.parse(await inClone(clones, project, 'show', `${main}:${file}`)) as { open?: unknown }).open;
    if (!Number.isSafeInteger(n) || (n as number) < 0)
      return { unread: `${file} does not say how many rules are open.` };
    open += n as number;
  }
  if (!open) return { found: [] };
  const what = `${open} ${open === 1 ? 'rule has' : 'rules have'} no check and nobody who judges.`;
  return { found: [{ subject: 'rules', what, clears: 'Each has a check, a person who judges, or is gone.' }] };
}

const cloneUnread = (unread: string): ProjectReadings => ({
  'harness-version': { unread },
  'copied-files': { unread },
  'rules-open': { unread },
});

/** What a project's main shows in the live index's clone. */
export async function cloneReadings(clones: string, project: string): Promise<ProjectReadings> {
  const main = await mainOf(clones, project);
  if (!main) return cloneUnread("The live index's clone of this project cannot be read.");
  const read = (of: Promise<Reading>) => of.catch((e: unknown): Reading => ({ unread: `Not read: ${reason(e)}` }));
  return {
    'harness-version': await read(harnessVersion(clones, project, main)),
    'copied-files': await read(copiedFiles(clones, project, main)),
    'rules-open': await read(openRules(clones, project, main)),
  };
}

/** The finished worktrees of a project that are still on this Mac. */
export async function folderReading(folders: readonly GitFolder[], project: string): Promise<Reading> {
  const own = folders.filter((f) => f.repo.id === project);
  if (!own.length) return { unread: 'NERV does not know where this project is on this Mac.' };
  const failed: string[] = [];
  const done = await finishedFolders(own, (repo) => failed.push(repo));
  if (failed.length) return { unread: 'Git could not read a folder of this project.' };
  if (!done.length) return { found: [] };
  return {
    found: [
      {
        subject: 'folders',
        what: `${done.length} ${done.length === 1 ? 'folder' : 'folders'} whose work is on main: ${done.slice(0, 5).join(', ')}${done.length > 5 ? ', …' : ''}.`,
        clears: 'The sweep removes them.',
      },
    ],
  };
}

const friction = () =>
  new Promise<Reading>((done) =>
    execFile(
      process.execPath,
      [FRICTION, '--check'],
      { encoding: 'utf8', timeout: 5 * 60_000, maxBuffer: 16 * 1024 * 1024 },
      (e, stdout, stderr) =>
        done(frictionReading({ code: e ? (typeof e.code === 'number' ? e.code : null) : 0, stdout, stderr })),
    ),
  );

export interface KeeperSources {
  health: () => Promise<LiveIndexHealthView>;
  folders: () => readonly GitFolder[];
  /** The projects known when the live index does not answer. */
  known: () => string[];
  clones?: string;
  gh?: GhRun;
  now?: () => Date;
}

export function keeperReaders(sources: KeeperSources): KeeperReaders {
  const { clones = CLONES, gh = ghLater, now = () => new Date() } = sources;
  let health: LiveIndexHealthView = { state: 'failed', reason: 'It was not asked yet.' };
  return {
    async projects() {
      health = await sources
        .health()
        .catch((e: unknown): LiveIndexHealthView => ({ state: 'failed', reason: reason(e) }));
      return health.state === 'ready'
        ? { projects: health.projects.map((p) => p.repo), complete: true }
        : { projects: sources.known(), complete: false };
    },
    main: (project) => mainOf(clones, project),
    async look(project, { night }) {
      const p = health.state === 'ready' ? health.projects.find((x) => x.repo === project) : undefined;
      const silent =
        health.state === 'failed'
          ? `The live index did not answer: ${health.reason}`
          : health.state === 'not-set-up'
            ? 'The live index is not set up.'
            : 'The live index does not know this project.';
      // The clones are the index's own: as old as its last read.
      const old = p ? indexOld(p, now()) : silent;
      return {
        ...(p ? healthReadings(p, now()) : indexUnread(silent)),
        ...(old ? cloneUnread(old) : await cloneReadings(clones, project)),
        'idle-prs': await gh([
          'api',
          `repos/voidbrain/${project}/pulls?state=open&sort=updated&direction=asc&per_page=100`,
          '--jq',
          '[.[] | {number, updated_at}]',
        ]).then(
          (out) => idlePrReading(JSON.parse(out), now()),
          (e: unknown): Reading => ({ unread: `GitHub did not answer: ${reason(e)}` }),
        ),
        'folders-left': await folderReading(sources.folders(), project),
        ...(night ? { 'job-friction': await friction() } : {}),
      };
    },
  };
}
