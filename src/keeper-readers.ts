/**
 * F-256-T12: where the keeper's look reads, all without a model: the live index (`project_health`) and its clones of
 * every project's main, one GitHub request a project for the open pull requests, the finished folders on this Mac,
 * and at night the count of the coding jobs. What fails is a reading that says so. Plain TypeScript.
 */
import { execFile } from 'node:child_process';
import type { DatabaseSync } from 'node:sqlite';
import { homedir } from 'node:os';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { finishedFolders } from './finished-folders.ts';
import type { GitFolder } from './git-panel.ts';
import {
  frictionReading,
  gapReading,
  healthReadings,
  idlePrReading,
  indexOld,
  indexUnread,
  MAIN_RED,
  type ProjectReadings,
  type Reading,
} from './keeper.ts';
import { filesOf, inClone, INDEX_CLONES, mainOf, REPOSITORY } from './keeper-clones.ts';
import { outcomeReading } from './keeper-outcomes.ts';
import { queuedSteps, updaterHas } from './at-work.ts';
import { serviceReading } from './keeper-service.ts';
import { approvalReading } from './plan-reader.ts';
import type { KeeperReaders } from './keeper-watch.ts';
import type { QueueCause, QueueHealth } from './queue-idle.ts';
import { queueName } from './queue-runs.ts';
import { ghLaterAs, type GhRun } from './released-prerequisites.ts';
import { looksAt } from './keeper-duties.ts';
import { HOURS_LINES, hoursReading, REAL_HOURS } from './step-actuals.ts';
import type { Activity, LiveIndexHealthView } from './workshop-health.ts';
import { planRollout } from './harness-rollout.ts';
import { landerReading, openPrs, PR_FIELDS, prCount, prReading } from './keeper-prs.ts';
import { limitReading, pullRequestLimits } from './fixed-limits.ts';
import type { OpenPrCount } from './queues.ts';
import { stillDrafts } from './still-drafts.ts';
import { LandingRounds } from './landing-rounds.ts';
import { mainRuns, startAgain } from './main-runs.ts';
import type { LiveIndexGapsView } from './workshop-gaps.ts';
import type { LiveIndexGraphView } from './live-index.ts';
import { lateLookReading } from './late-looks.ts';
import { sideBranchReading } from './side-branches.ts';
import { tooBigReading } from './queue-too-big.ts';
import { strayReading } from './stray-documents.ts';
import { whyFailed } from './why-failed.ts';

const FRICTION = fileURLToPath(new URL('../tools/job-friction.mjs', import.meta.url));
const VERSION = /^\d+\.\d+\.\d+$/;

/** What a project's .harness.json says: its harness's version, the template it comes from and the files copied. */
async function harnessOf(clones: string, project: string, main: string) {
  const stamp = JSON.parse(await inClone(clones, project, 'show', `${main}:.harness.json`)) as {
    version?: unknown;
    template?: { repo?: unknown };
    copied?: Record<string, unknown>;
  };
  const template = basename(String(stamp.template?.repo ?? ''));
  const version = String(stamp.version);
  if (!VERSION.test(version) || !REPOSITORY.test(template))
    throw new Error('.harness.json does not name its version and its template.');
  return { version, template, copied: Object.entries(stamp.copied ?? {}) };
}

async function harnessVersion(clones: string, project: string, main: string): Promise<Reading> {
  const { version, template } = await harnessOf(clones, project, main);
  const tags = (await inClone(clones, template, 'tag', '--list', 'v*', '--sort=-version:refname')).split('\n');
  const newest = tags.find((t) => VERSION.test(t.slice(1)))?.slice(1);
  if (!newest) return { unread: `The template ${template} has no released version here.` };
  if (!planRollout(newest, [{ project, version }]).length) return { found: [] };
  const what = `The harness is ${version}; the newest is ${newest}.`;
  return { found: [{ subject: 'harness', what, clears: 'The project is reconciled with the newest harness.' }] };
}

async function copiedFiles(clones: string, project: string, main: string): Promise<Reading> {
  const { version, template, copied } = await harnessOf(clones, project, main);
  if (!copied.length) return { unread: '.harness.json names no copied file.' };
  const own = await filesOf(clones, project, main);
  let source: Map<string, string>;
  try {
    source = await filesOf(clones, template, `refs/tags/v${version}`);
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
  let rules = 0;
  let instructions = 0;
  let waiting = 0;
  for (const file of ['docs/rules-enforced.json', 'tools/rules-enforced.json']) {
    // A harness before 18.0.0 has no number for the instructions of its procedure pages.
    const {
      open,
      openProcedures = 0,
      notRunning = {},
    } = JSON.parse(await inClone(clones, project, 'show', `${main}:${file}`)) as {
      open?: unknown;
      openProcedures?: unknown;
      /** Checks of the harness that do not run in this project yet, each with its step (src/rules-map.ts). */
      notRunning?: unknown;
    };
    if (![open, openProcedures].every((n) => Number.isSafeInteger(n) && (n as number) >= 0))
      return { unread: `${file} does not say how many rules are open.` };
    if (!notRunning || typeof notRunning !== 'object')
      return { unread: `${file} does not say which checks do not run.` };
    waiting += Object.keys(notRunning).length;
    rules += open as number;
    instructions += openProcedures as number;
  }
  const counts = [
    ...(rules ? [`${rules} ${rules === 1 ? 'rule' : 'rules'}`] : []),
    ...(instructions ? [`${instructions} ${instructions === 1 ? 'instruction' : 'instructions'}`] : []),
  ];
  if (!counts.length && !waiting) return { found: [] };
  const what = [
    ...(counts.length ? [`${counts.join(' and ')} with no check and nobody who judges.`] : []),
    ...(waiting
      ? [
          `${waiting} ${waiting === 1 ? 'check that does' : 'checks that do'} not run here yet; notRunning in docs/rules-enforced.json names ${waiting === 1 ? 'its step' : 'their steps'}.`,
        ]
      : []),
  ].join(' ');
  return { found: [{ subject: 'rules', what, clears: 'Each has a check, a person who judges, or is gone.' }] };
}

async function realHours(clones: string, project: string, main: string): Promise<Reading> {
  const lines = await inClone(clones, project, 'grep', '-E', HOURS_LINES, main, '--', 'docs/work/tasks').catch(
    (e: { code?: unknown }) => {
      if (e.code === 1) return ''; // git grep found nothing
      throw e;
    },
  );
  const own = await inClone(clones, project, 'ls-tree', '--name-only', main, '--', REAL_HOURS);
  const said = own ? (JSON.parse(await inClone(clones, project, 'show', `${main}:${REAL_HOURS}`)) as object) : {};
  return hoursReading(lines, new Date(), 'through' in said ? String(said.through) : '');
}

/**
 * B-649: main is red only when a job ran and failed; one that no machine took is started again, once. It is green when
 * each workflow that the live index calls failed has a newer good run; what GitHub does not show is not known.
 */
async function redMain(
  red: Reading,
  ci: Activity | undefined,
  gh: GhRun,
  db: DatabaseSync,
  project: string,
  now: Date,
) {
  if (!('found' in red) || !red.found.some((f) => f.what === MAIN_RED)) return red;
  try {
    const { failed, good, notRun, stopped } = await mainRuns(gh, project);
    const again = await startAgain(db, gh, project, notRun, now);
    if (failed.length || (stopped && !again)) return red;
    const failing = ci?.failing ?? [];
    // The index names the run of the first one.
    const seen = Number(/\/runs\/(\d+)/.exec(ci?.evidence ?? '')?.[1] ?? 0);
    const open = failing.filter(
      (name, i) => !notRun.some((r) => r.workflowName === name) && !((good.get(name) ?? -1) >= (i ? 0 : seen)),
    );
    if (open.length || !failing.length) {
      const unknown = `GitHub shows no newer good run on main of ${open.join(', ') || 'what failed'}.`;
      return { unread: [again, unknown].filter(Boolean).join(' ') };
    }
    return again ? { unread: again, over: true as const } : { found: [] };
  } catch (e) {
    return { unread: `GitHub did not answer: ${whyFailed(e)}` };
  }
}

/** What is found while somebody has it in hand. */
const inHand = (r: Reading, has: boolean): Reading =>
  has && 'found' in r && r.found.length ? { found: [], held: r.found.map((f) => f.subject) } : r;

const cloneUnread = (unread: string): ProjectReadings => ({
  'finding-outcomes': { unread },
  'harness-version': { unread },
  'copied-files': { unread },
  'rules-open': { unread },
  'real-hours': { unread },
});

/** What a project's main shows in the live index's clone. */
export async function cloneReadings(clones: string, project: string): Promise<ProjectReadings> {
  const main = await mainOf(clones, project);
  if (!main) return cloneUnread("The live index's clone of this project cannot be read.");
  const read = (of: Promise<Reading>) => of.catch((e: unknown): Reading => ({ unread: `Not read: ${whyFailed(e)}` }));
  return {
    'harness-version': await read(harnessVersion(clones, project, main)),
    'finding-outcomes': await outcomeReading(clones, project),
    'copied-files': await read(copiedFiles(clones, project, main)),
    'rules-open': await read(openRules(clones, project, main)),
    'real-hours': await read(realHours(clones, project, main)),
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

/** Causes that no time and no other work ends: a person or a repair has to. */
const STOPS: ReadonlySet<QueueCause> = new Set(['card-size', 'not-ready', 'start-failed']);
const STOPPED_MS = 30 * 60_000;

/** F-185-T48: the queues with work that start none of it, and that nothing will start again. */
function stoppedQueues(health: readonly QueueHealth[] | undefined, now: Date): Reading {
  if (!health) return { unread: 'The queues cannot be read here.' };
  const stopped = health.filter(
    (h) =>
      h.state === 'idle' &&
      h.causes.some((c) => STOPS.has(c)) &&
      h.since !== null &&
      now.getTime() - Date.parse(h.since) > STOPPED_MS,
  );
  return {
    found: stopped.map((h) => ({
      subject: queueName(h.queue),
      what: `${queueName(h.queue)}${h.batch === null ? '' : `, batch ${h.batch},`} has started nothing for over 30 minutes: ${h.wait}.`,
      clears: 'The queue starts a step, or its batch closes.',
      since: h.since!,
    })),
  };
}

export interface KeeperSources {
  index: {
    liveIndexHealth(): Promise<LiveIndexHealthView>;
    liveIndexGaps(): Promise<LiveIndexGapsView>;
    /** F-256-T78: the steps, for the built ones whose look is late. */
    liveIndexGraph?(): Promise<LiveIndexGraphView>;
    /** F-185-T48: each coding queue as its supervisor's last pass left it. */
    queueHealth?(): readonly QueueHealth[];
  };
  folders: () => readonly GitFolder[];
  /** The projects NERV works on, whatever the live index names. */
  known: () => string[];
  /** F-192-T06: NERV's own database, where the lander's rounds are. */
  db?: () => DatabaseSync;
  /** F-256-T73: the owner's own limit of ready pull requests (`queueOpenPrLimit`), when one is set. */
  prLimit?: () => number | undefined;
  clones?: string;
  gh?: GhRun;
  now?: () => Date;
  /** The owner's home folder, where stray documents are looked for. */
  home?: string;
}

export function keeperReaders(sources: KeeperSources): KeeperReaders {
  const { clones = INDEX_CLONES, gh = ghLaterAs('keeper'), now = () => new Date(), home = homedir() } = sources;
  const failed = (why: string) => ({ state: 'failed' as const, reason: why });
  let health: LiveIndexHealthView = failed('It was not asked yet.');
  let gaps: LiveIndexGapsView = health;
  let graph: LiveIndexGraphView = health;
  return {
    async projects() {
      health = await sources.index.liveIndexHealth().catch((e: unknown) => failed(whyFailed(e)));
      gaps = await sources.index.liveIndexGaps().catch((e: unknown) => failed(whyFailed(e)));
      graph = sources.index.liveIndexGraph
        ? await sources.index.liveIndexGraph().catch((e: unknown) => failed(whyFailed(e)))
        : failed('The step graph is not offered.');
      const known = sources.known();
      if (health.state !== 'ready') return { projects: known, complete: false };
      // One that NERV works on and the index leaves out is looked at too, and says that it is not read.
      return { projects: [...new Set([...health.projects.map((p) => p.repo), ...known])], complete: true };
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
      const said = p ? healthReadings(p, now()) : indexUnread(silent);
      const ci = p?.activities?.find((a) => a.kind === 'ci');
      let asked: Set<string> | undefined;
      let count: OpenPrCount = { open: null, why: 'GitHub was not asked.' };
      return {
        ...said,
        ...(said['main-ci'] && sources.db
          ? { 'main-ci': await redMain(said['main-ci'], ci, gh, sources.db(), project, now()) }
          : {}),
        ...(old ? cloneUnread(old) : await cloneReadings(clones, project)),
        'approvals-open': old
          ? { unread: old }
          : await approvalReading(clones, project, health.state === 'ready' ? health.projects.map((x) => x.repo) : []),
        'waits-on-done': old ? { unread: old } : gapReading(gaps, project),
        'late-looks': old
          ? { unread: old }
          : lateLookReading(graph, project, now(), sources.db ? queuedSteps(sources.db()) : new Set()),
        'too-big': old
          ? { unread: old }
          : sources.db
            ? tooBigReading(sources.db(), graph, project, now(), queuedSteps(sources.db()))
            : { unread: 'The steps the jobs set aside cannot be read here.' },
        ...(looksAt(project).some((d) => d.id === 'service-behind')
          ? {
              'service-behind': old
                ? { unread: old }
                : inHand(
                    await serviceReading(clones, project),
                    !!sources.db && updaterHas(sources.db(), project, now()),
                  ),
            }
          : {}),
        'idle-prs': await gh([
          'api',
          `repos/voidbrain/${project}/pulls?state=open&sort=updated&direction=asc&per_page=100`,
          '--jq',
          PR_FIELDS,
        ]).then(
          (out) => {
            const list: unknown = JSON.parse(out);
            count = prCount(list, sources.db ? stillDrafts(sources.db(), project, now()) : new Map());
            const idle = idlePrReading(list, now());
            if ('found' in idle) asked = new Set([...openPrs(list, project).values()].map((pr) => pr.ref));
            if (!sources.db || 'unread' in idle) return idle;
            return prReading(idle, openPrs(list, project), sources.db(), project, now());
          },
          (e: unknown): Reading => {
            const unread = `GitHub did not answer: ${whyFailed(e)}`;
            count = { open: null, why: unread };
            return { unread };
          },
        ),
        // After 'idle-prs', whose list it counts.
        'limits-near': limitReading(pullRequestLimits(sources.prLimit?.()), count),
        landing: sources.db
          ? landerReading(new LandingRounds(sources.db()).view(now()), project, now())
          : { unread: 'The rounds of the lander cannot be read here.' },
        ...(looksAt(project).some((d) => d.id === 'queues-stopped')
          ? { 'queues-stopped': stoppedQueues(sources.index.queueHealth?.(), now()) }
          : {}),
        'folders-left': await folderReading(sources.folders(), project),
        // After 'idle-prs', which asks GitHub for the open pull requests.
        'branches-left': await sideBranchReading(sources.folders(), project, asked, now()),
        ...(night ? { 'job-friction': await friction() } : {}),
        ...(night && looksAt(project).some((d) => d.id === 'stray-documents')
          ? {
              'stray-documents': await strayReading(
                home,
                sources.folders().map((f) => f.repo),
              ),
            }
          : {}),
      };
    },
  };
}
