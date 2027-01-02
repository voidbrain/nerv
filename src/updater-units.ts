/**
 * F-256-T18: the apps and services the updater knows on this machine, each with the update it already has: NERV by its own
 * schedule, a registered Mac app by its Update, Coordinator as its docs/live-index-install.md says (pull forward only,
 * start again). What cannot be read says why.
 */
import { explained, type QueueCause, type QueueHealth } from './queue-idle.ts';
import { execFile } from 'node:child_process';
import type { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';
import type { AppRow } from './app-row.ts';
import type { AppRunner } from './apps-launchd.ts';
import { inspectApp, readApps } from './apps.ts';
import { gitCommandEnv } from './coding-job.ts';
import { inClone, REPOSITORY } from './keeper-clones.ts';
import { heldAt, runningService, SERVICES } from './keeper-service.ts';
import { ghLaterAs, type GhRun } from './released-prerequisites.ts';
import { remoteGitText } from './remote-git.ts';
import { lostKept, readKept } from './restart-kept.ts';
import { newestPassed, RUNS_READ } from './update-green.ts';
import { QUEUE_LACKS, type Before, type QueueLack, type Unit } from './updater-role.ts';

const COORDINATOR = 'coordinator';
/** What a page may take after a restart; the server itself ends a request after 15 seconds. */
const PAGE_MS = 20_000;
const GIT_MS = 60_000;

export interface MainReader {
  /** The newest commit of a project's main that passed, and since when main has had newer code; null: not behind. */
  (repo: string, running: string): Promise<{ commit: string; since: string | null }>;
}
/** Each project's main from the live index's clones, and its runs from GitHub: one request a look. */
export const mainReader =
  (clones: string, gh: GhRun = ghLaterAs('updater')): MainReader =>
  async (repo, running) => {
    if (!REPOSITORY.test(repo)) throw new Error('Its project is not known.');
    const said = await gh([
      'api',
      `repos/voidbrain/${repo}/actions/runs?branch=main&event=push&per_page=${RUNS_READ}`,
      '--jq',
      '[.workflow_runs[] | {head_sha, event, head_branch, status, conclusion}]',
    ]).catch(() => {
      throw new Error('GitHub did not answer.');
    });
    const commit = newestPassed(JSON.parse(said) as Parameters<typeof newestPassed>[0]);
    if (!commit) throw new Error('No new commit on main has passed every check.');
    const newer = (a: string, b: string) =>
      inClone(clones, repo, 'merge-base', '--is-ancestor', a, b).then(
        () => true,
        () => false,
      );
    if (running === commit || (await newer(commit, running))) return { commit, since: null };
    if (!(await newer(running, commit))) throw new Error(`It runs ${running.slice(0, 9)}, which is not on main.`);
    // Text for people does not make it behind.
    const came = await inClone(
      clones,
      repo,
      ...['log', '--first-parent', '--reverse', '--format=%cI', `${running}..${commit}`],
      ...['--', '.', ':(exclude)docs', ':(exclude,glob)**/*.md'],
    );
    const first = Date.parse(came.split('\n')[0]!);
    return { commit, since: Number.isNaN(first) ? null : new Date(first).toISOString() };
  };

const run = async (program: string, ...args: string[]) =>
  (await promisify(execFile)(program, args, { encoding: 'utf8', env: gitCommandEnv(), timeout: GIT_MS })).stdout.trim();

export interface CoordinatorTools {
  service: typeof runningService;
  /** Starts its service again. */
  restart(): Promise<unknown>;
}
const COORDINATOR_TOOLS: CoordinatorTools = {
  service: runningService,
  restart: () => run('/bin/launchctl', 'kickstart', '-k', `gui/${process.getuid?.()}/${SERVICES.coordinator}`),
};

export function coordinatorUnit(main: MainReader, tools: CoordinatorTools = COORDINATOR_TOOLS): Unit {
  const git = async (...args: string[]) => run('git', '-C', (await tools.service(COORDINATOR)).folder, ...args);
  return {
    id: COORDINATOR,
    project: COORDINATOR,
    name: 'Coordinator',
    target: 'service:coordinator',
    async running() {
      const { folder, started } = await tools.service(COORDINATOR);
      const commit = await heldAt(folder, started);
      if (!commit) throw new Error('the commit it was started with is not known');
      return commit;
    },
    newest: (running) => main(COORDINATOR, running),
    async hold(to) {
      if ((await git('rev-parse', '--abbrev-ref', 'HEAD')) !== 'main') return 'Its folder is not on main.';
      if (await git('status', '--porcelain', '--untracked-files=no')) return 'Its folder has changes nobody committed.';
      const cwd = (await tools.service(COORDINATOR)).folder;
      await remoteGitText(['fetch', '-q', 'origin', 'main'], { cwd, env: gitCommandEnv(), timeoutMs: GIT_MS });
      // Its documented update installs nothing.
      return (await git('diff', '--name-only', 'HEAD', to, '--', 'package-lock.json'))
        ? 'Its packages changed: they must be installed by hand.'
        : null;
    },
    async update(to) {
      await git('merge', '-q', '--ff-only', to);
      await tools.restart();
    },
    async back(to) {
      // The folder is clean and holds only what the update brought; --keep refuses anything else.
      await git('reset', '-q', '--keep', to);
      await tools.restart();
    },
  };
}

type AppsAtHand = Pick<AppRunner, 'place' | 'row' | 'update'>;

/** Why an app is not updated by itself, from its row on the Apps page. */
export function appHold(row: AppRow | undefined, to: string): string | null {
  if (!row) return 'It is not registered any more.';
  if (row.state === 'changed') return `Its Open button would stay away: ${row.why ?? 'its files changed.'}`;
  if (row.busy) return 'It has something unsaved.';
  if (row.busy === null) return 'It runs and does not say whether something is unsaved.';
  if (!row.buttons.includes('update'))
    return (
      row.why ?? (row.update ? 'Its registration does not say how to build it.' : 'Its page offers no update now.')
    );
  return row.update?.newest === to ? null : 'The folder it is built from does not have that version yet.';
}

/** Each registered Mac app, with the Update of its page: that one tries the new version and puts the old one back. */
export function appUnits(
  runner: AppsAtHand,
  main: MainReader,
  repos: () => readonly { id: string; localPath: string }[],
): Unit[] {
  const { place } = runner;
  // Its project is the one whose folder it is built from; one built from another folder of it has the project's name.
  const projectOf = (id: string, checkout: string) =>
    repos().find((r) => r.localPath === checkout)?.id ?? repos().find((r) => r.id === id)?.id ?? '';
  return [...readApps(place.home).values()].flatMap((entry): Unit[] => {
    if (entry.kind !== 'mac') return [];
    const { id, app } = entry;
    return [
      {
        id,
        project: projectOf(id, app.source.checkout),
        name: app.name,
        target: `app:${id}`,
        running: async () => inspectApp(place, id, app.runs).app.source.commit,
        newest: (running) => main(projectOf(id, app.source.checkout), running),
        hold: async (to) => appHold(await runner.row(id), to),
        async update() {
          const answer = await runner.update(id, 'update');
          if (answer.status !== 202) throw new Error(answer.error ?? 'It did not start.');
        },
        async look() {
          const row = await runner.row(id);
          if (row?.failed) return [`Its own update stopped (${row.failed.why}) and the version before stays.`];
          return row && ['running', 'off', 'updating', 'starting'].includes(row.state)
            ? []
            : [`It is ${row?.state ?? 'not registered'}.`];
        },
      },
    ];
  });
}

type Get = (path: string) => Promise<unknown>;
/** Reads NERV's own pages as a browser does, on this machine only. */
export const ownPages =
  (origin: string, token: () => string, fetchFn: typeof fetch = fetch): Get =>
  async (path) => {
    const res = await fetchFn(origin + path, {
      headers: path.startsWith('/api/') ? { authorization: `Bearer ${token()}` } : {},
      signal: AbortSignal.timeout(PAGE_MS),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return path.startsWith('/api/') ? res.json() : res.text();
  };

/** The projects of the Summary with how many steps each has, and how many queues go on or should and do not. */
export async function readBefore(get: Get): Promise<Before> {
  const health = (await get('/api/live-index/health')) as { state: string; projects?: { repo: string }[] };
  const graph = (await get('/api/live-index/graph')) as { state: string; graph?: { nodes: { id: string }[] } };
  if (health.state !== 'ready' || graph.state !== 'ready') throw new Error('the live index does not answer');
  const steps: Record<string, number> = Object.fromEntries((health.projects ?? []).map((p) => [p.repo, 0]));
  for (const { id } of graph.graph?.nodes ?? []) {
    const repo = id.split(':')[0]!;
    if (repo in steps) steps[repo]!++;
  }
  const { queues } = (await get('/api/queues/health')) as {
    queues: { state: string; causes?: QueueCause[] }[];
  };
  const count = (...states: string[]) => queues.filter((q) => states.includes(q.state)).length;
  return {
    steps,
    moving: count('working', 'waiting'),
    idle: queues.filter((q) => q.state === 'idle' && !explained(q.causes)).length,
  };
}

/**
 * F-256-T35: what every queue lacks, of the three that no update is taken back for, and whether a queue works. A queue
 * that need not work (the owner's Pause or Stop, above the number, no batch) does not count.
 */
export async function lacking(get: Get): Promise<{ every: QueueLack | null; works: boolean }> {
  const { queues } = (await get('/api/queues/health')) as { queues: Pick<QueueHealth, 'state' | 'causes'>[] };
  const counted = queues.filter(
    ({ state, causes }) =>
      state !== 'paused' && state !== 'stopped' && !causes.some((c) => c === 'above' || c === 'no-work'),
  );
  const every = QUEUE_LACKS.find((lack) => counted.length > 0 && counted.every((q) => q.causes.includes(lack)));
  return { every: every ?? null, works: queues.some((q) => q.state === 'working') };
}

const words = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/\.$/, '');

/** One heard of later than this before an update was there when it came. */
const THERE_MS = 10 * 60_000;

/** The other bases that are on: each with whether it says that all works there. */
async function readBases(get: Get) {
  const list = (await get('/api/bases')) as {
    baseId: string;
    status: string;
    self: boolean;
    online: boolean;
    lastSeen?: string | null;
    health: { state: string; reasons: string[] } | null;
  }[];
  return list.filter((b) => b.status === 'enrolled' && !b.self);
}

/**
 * F-256-T72: what an update of NERV can break beside its own pages: the other bases, and what was open here. The version
 * before mends neither, so it is said and nothing goes back.
 */
export const besideNerv = (get: Get, db: DatabaseSync) => ({
  async now(): Promise<Pick<Before, 'bases' | 'kept' | 'unread'>> {
    const now: Pick<Before, 'bases' | 'kept'> = {};
    const unread: string[] = [];
    try {
      const on = (await readBases(get)).filter((b) => b.online);
      now.bases = Object.fromEntries(on.map((b) => [b.baseId, b.health?.state !== 'degraded']));
    } catch (e) {
      unread.push(`The other bases were not read before the update: ${words(e)}.`);
    }
    try {
      now.kept = readKept(db);
    } catch (e) {
      unread.push(`What was open was not read before the update: ${words(e)}.`);
    }
    return { ...now, ...(unread.length ? { unread } : {}) };
  },
  async also(before: Before, began: string): Promise<string[]> {
    const wrong = [...(before.unread ?? [])];
    try {
      wrong.push(...lostKept(before.kept ?? {}, db));
    } catch (e) {
      wrong.push(`What is open cannot be read: ${words(e)}.`);
    }
    try {
      // One that the owner took out meanwhile is not in the list.
      for (const { baseId, online, lastSeen, health } of await readBases(get)) {
        const well = before.bases?.[baseId];
        if (well === undefined) continue;
        // The reading before is up to an hour old: one that fell asleep since then was away already.
        const away = !!lastSeen && Date.parse(began) - Date.parse(lastSeen) > THERE_MS;
        if (!online) wrong.push(...(away ? [] : [`${baseId} did not come back after the update.`]));
        else if (well && health?.state === 'degraded')
          wrong.push(`${baseId} works worse since the update: ${health.reasons.join(', ')}.`);
      }
    } catch (e) {
      wrong.push(`The other bases cannot be read: ${words(e)}.`);
    }
    return wrong;
  },
});

/** What does not work any more after an update; an empty list: all does. */
export async function lookAfter(get: Get, before: Before): Promise<string[]> {
  const wrong: string[] = [];
  const said = (what: string) => (e: unknown) => {
    wrong.push(`${what}: ${e instanceof Error ? e.message : String(e)}.`);
    return null;
  };
  await get('/').catch(said('The page does not answer'));
  const now = await readBefore(get).catch(said('The Summary cannot be read'));
  if (now) {
    for (const [repo, steps] of Object.entries(before.steps))
      if (!(repo in now.steps)) wrong.push(`${repo} is missing in the Summary.`);
      else if (steps && !now.steps[repo]) wrong.push(`${repo} has no steps in the Summary.`);
    // A queue that stands still for a reason NERV knows (the open PRs, the owner, a card), or did before, says nothing of
    // the update.
    if (before.moving && !now.moving && now.idle > before.idle) wrong.push('No queue starts anything any more.');
  }
  const rules = (await get('/api/live-index/rules').catch(said('The Rules page does not answer'))) as {
    state: string;
  } | null;
  if (rules && rules.state !== 'ready') wrong.push('The Rules page has nothing to show.');
  return wrong;
}
