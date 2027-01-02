import { execFile } from 'node:child_process';
import { request } from 'node:http';
import { connect } from 'node:net';
import type { AppButton, AppRow, AppsAnswer, AppState } from './app-row.ts';
import {
  NotInstalled,
  agentPath,
  appLabel,
  appPort,
  idleMinutes,
  inspectApp,
  readApps,
  type AppsPlace,
  type InstalledApp,
  type MacApp,
} from './apps.ts';

/**
 * F-265-T03: whether each registered app runs, by the proofs of docs/decisions/app-contract.md ("The states and what
 * proves them"). NERV looks when somebody asks, never in the
 * background, and only asks: src/apps-launchd.ts starts and stops. Once a minute src/apps-idle.ts asks for health alone.
 */
export interface AppHealth {
  app: string;
  version: string;
  lastUse: string;
  busy: boolean;
}
export type RunProgram = (
  program: string,
  args: string[],
  env?: Record<string, string>,
) => Promise<{ status: number; out: string }>;
/** The questions to this Mac; tests answer them. */
export interface Probes {
  run: RunProgram;
  /** Whether 127.0.0.1 accepts a connection on the port. */
  connects: (port: number) => Promise<boolean>;
  health: (port: number, id: string) => Promise<AppHealth | null>;
  now: () => number;
}

/** What NERV itself is doing or left half done with an app: F-265-T04 (lock, start) and F-265-T07 (update) tell it. */
export interface AppWork {
  /** The record of its last update cannot be read: nothing about the app is sure. */
  unsure?: string;
  updating?: boolean;
  startedAt?: number;
  /** NERV's last start of it had no answer in time. */
  didNotStart?: boolean;
  /** The phase written last when no process holds the lock, and the new version folder of that update. */
  unfinished?: { phase: 'switch' | 'try' | 'back'; folder: string; back: NonNullable<AppRow['back']> };
  /** Why the last update did not end well, and the version folder it began from. */
  failed?: NonNullable<AppRow['failed']> & { from: string };
}

const LOOK_MS = 5_000;
const HEALTH_MS = 2_000;
const HEALTH_BYTES = 4096;
/** How long a started app has to answer. */
export const START_LIMIT_MS = 60_000;

/** One program by its absolute path, no shell, a fixed environment, 5 seconds. A signal or a missing program throws. */
const runProgram: RunProgram = (program, args, env = {}) =>
  new Promise((done, fail) => {
    execFile(
      program,
      args,
      { timeout: LOOK_MS, maxBuffer: 1024 * 1024, env: { PATH: '/usr/bin:/bin', LANG: 'C', ...env } },
      (error, stdout) => {
        if (!error) done({ status: 0, out: stdout });
        else if (typeof error.code === 'number') done({ status: error.code, out: stdout });
        else fail(new Error(`${program} did not answer.`));
      },
    );
  });

const connects = (port: number): Promise<boolean> =>
  new Promise((done) => {
    const socket = connect({ host: '127.0.0.1', port });
    const end = (yes: boolean) => {
      socket.destroy();
      done(yes);
    };
    socket.setTimeout(1_000, () => end(false));
    socket.once('connect', () => end(true));
    socket.once('error', () => end(false));
  });

function checkHealth(text: string, id: string): AppHealth | null {
  let v: Record<string, unknown> | null;
  try {
    v = JSON.parse(text) as Record<string, unknown> | null;
  } catch {
    return null;
  }
  return v &&
    Object.keys(v).sort().join() === 'app,busy,lastUse,version' &&
    v.app === id &&
    typeof v.version === 'string' &&
    typeof v.busy === 'boolean' &&
    typeof v.lastUse === 'string' &&
    /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(v.lastUse) &&
    Number.isFinite(Date.parse(v.lastUse))
    ? (v as unknown as AppHealth)
    : null;
}

/** `GET /app/health`: 2 seconds in all, no redirect, 4 KB, exactly the four fields and the right id; else null. */
export const readHealth = (port: number, id: string): Promise<AppHealth | null> =>
  new Promise((done) => {
    const signal = AbortSignal.timeout(HEALTH_MS);
    const ask = request({ host: '127.0.0.1', port, path: '/app/health', agent: false, signal }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => {
        text += chunk;
        if (text.length > HEALTH_BYTES) {
          done(null);
          ask.destroy();
        }
      });
      res.on('end', () => done(res.statusCode === 200 ? checkHealth(text, id) : null));
      res.on('error', () => done(null));
    });
    ask.on('error', () => done(null));
    ask.end();
  });

export const macProbes: Probes = { run: runProgram, connects, health: readHealth, now: Date.now };

interface Loaded {
  path: string;
  pid?: number;
  args: string[];
}
/** What launchd has under the app's label; null: nothing. Throws when launchd does not say. */
export async function askLaunchd(
  probes: Probes,
  uid: number,
  id: string,
  label = appLabel(id),
): Promise<Loaded | null> {
  const { status, out } = await probes.run('/bin/launchctl', ['print', `gui/${uid}/${label}`]);
  if (status === 113) return null; // "Could not find service"
  const path = /^\tpath = (.+)$/m.exec(out)?.[1];
  if (status !== 0 || !path) throw new Error('launchd did not say whether it runs.');
  const pid = /^\tpid = (\d+)$/m.exec(out)?.[1];
  const args = /^\targuments = \{\n((?:\t\t.*\n)*)\t\}$/m.exec(out)?.[1] ?? '';
  return {
    path,
    ...(pid ? { pid: Number(pid) } : {}),
    args: args
      .split('\n')
      .filter(Boolean)
      .map((line) => line.slice(2)),
  };
}

interface Listener {
  pid: number;
  command: string;
  address: string;
}
/** Who listens on the port among the owner's own programs: lsof shows no other user's. */
async function askPort(probes: Probes, port: number): Promise<Listener[]> {
  const args = ['-nPw', `-iTCP:${port}`, '-sTCP:LISTEN', '-Fpcn'];
  const { out } = await probes.run('/usr/sbin/lsof', args);
  const listeners: Listener[] = [];
  let pid = 0;
  let command = '';
  for (const line of out.split('\n')) {
    if (line[0] === 'p') pid = Number(line.slice(1));
    else if (line[0] === 'c') command = line.slice(1, 41);
    else if (line[0] === 'n') listeners.push({ pid, command, address: line.slice(1) });
  }
  return listeners;
}

const GIT_ENV = {
  GIT_OPTIONAL_LOCKS: '0',
  GIT_NO_LAZY_FETCH: '1',
  GIT_TERMINAL_PROMPT: '0',
};
/**
 * The newest commit this Mac knows, when the installed one is behind it. Read only, no fetch: late, never early. A
 * checkout or commit that is missing says nothing. The settings switched off could run a program of the checkout's.
 */
async function askUpdate(probes: Probes, checkout: string, installed: string): Promise<AppRow['update']> {
  const off = ['core.hooksPath=/dev/null', 'core.fsmonitor=false', 'log.showSignature=false'];
  const git = (...args: string[]) =>
    probes.run('/usr/bin/git', ['--no-pager', '-C', checkout, ...off.flatMap((o) => ['-c', o]), ...args], GIT_ENV);
  const main = 'refs/remotes/origin/main';
  try {
    const head = await git('rev-parse', '--verify', '--quiet', `${main}^{commit}`);
    const newest = head.out.trim();
    if (head.status !== 0 || !/^[0-9a-f]{40}$/.test(newest) || newest === installed) return undefined;
    if ((await git('merge-base', '--is-ancestor', installed, newest)).status !== 0) return undefined;
    const moved = await git('log', '-g', '-1', '--date=unix', '--format=%gd', main, '--');
    const at = /@\{(\d{1,11})\}/.exec(moved.out)?.[1];
    return { installed, newest, ...(at ? { seenAt: new Date(Number(at) * 1000).toISOString() } : {}) };
  } catch {
    return undefined;
  }
}

export interface AppFacts {
  /** The registered launchd file and the arguments it holds now. */
  agent: string;
  args: string[];
  port: number;
  always: boolean;
  installed: boolean;
  changed?: string;
  updating?: boolean;
  phase?: 'switch' | 'try' | 'back';
  loaded: Loaded | null;
  listeners: Listener[];
  /** The port accepted a connection, whoever listens. */
  answers: boolean;
  health: AppHealth | null;
  justStarted: boolean;
  /** A newer version is known and the app has a build file. */
  updatable: boolean;
}

/** launchd's own process, from the registered file and version, listens alone on 127.0.0.1. */
const alone = (f: Omit<AppFacts, 'health'>): boolean =>
  f.loaded?.pid !== undefined &&
  f.loaded.path === f.agent &&
  f.loaded.args.join('\n') === f.args.join('\n') &&
  f.listeners.length > 0 &&
  f.listeners.every((l) => l.pid === f.loaded?.pid && l.address === `127.0.0.1:${f.port}`);

/** The contract's table for an app on this Mac: the first row that fits is the state. */
export function stateOf(f: AppFacts): { state: AppState; buttons: AppButton[] } {
  const loaded = f.loaded !== null;
  const stop: AppButton[] = loaded ? ['stop'] : [];
  const update: AppButton[] = f.updatable ? ['update'] : [];
  const sound = f.installed && !f.changed;
  const running = sound && alone(f) && f.health !== null;
  const others = f.listeners.some((l) => l.pid !== f.loaded?.pid) || (f.answers && !f.listeners.length);
  if (f.updating) return { state: 'updating', buttons: [] };
  if (f.phase && !(running && f.phase !== 'back')) return { state: 'unfinished', buttons: ['back'] };
  if (!f.installed) return { state: 'not-installed', buttons: [] };
  if (f.changed) return { state: 'changed', buttons: ['register', ...stop] };
  if (others) return { state: 'port-used', buttons: stop };
  if (running) return { state: 'running', buttons: ['open', 'stop', ...update] };
  if (loaded && f.justStarted) return { state: 'starting', buttons: stop };
  if (loaded && (f.loaded?.pid !== undefined || f.always)) return { state: 'not-answering', buttons: stop };
  return { state: 'off', buttons: ['open', ...update] };
}

/** One registered app of this Mac with its state now. */
export async function appRow(place: AppsPlace, probes: Probes, entry: MacApp, work: AppWork): Promise<AppRow> {
  const { id, app } = entry;
  const always = app.runs === 'always';
  let row: AppRow = {
    id,
    kind: 'mac',
    name: app.name,
    icon: app.icon,
    what: app.what,
    address: app.address,
    state: 'not-answering',
    buttons: [],
    runs: app.runs,
    idleMinutes: idleMinutes(entry),
  };
  if (work.unsure) return { ...row, why: work.unsure };
  let now: InstalledApp | undefined;
  let installed = true;
  let changed: string | undefined;
  // In `switch` and `try` the new folder of that update is the one that must be there.
  const { phase, folder } = work.unfinished ?? {};
  const expected = folder && phase !== 'back' ? folder : entry.current;
  try {
    now = inspectApp(place, id, app.runs);
    if (now.current !== expected) changed = `It runs from ${now.current}, not from ${expected}.`;
    else if (now.fingerprint !== entry.fingerprint) changed = 'Its launchd file or app.json is not the registered one.';
  } catch (e) {
    if (e instanceof NotInstalled) installed = false;
    else changed = e instanceof Error ? e.message : 'Its files cannot be read.';
  }
  if (now) row = { ...row, version: now.app.version };
  try {
    const port = appPort(app.address);
    const loaded = await askLaunchd(probes, place.uid, id);
    // Connect first: a listener that lsof does not show afterwards is another user's.
    const answers = await probes.connects(port);
    const listeners = await askPort(probes, port);
    const seen = {
      agent: agentPath(place, id, app.runs),
      args: now?.args ?? [],
      port,
      always,
      installed,
      changed,
      updating: work.updating,
      phase,
      loaded,
      listeners,
      answers,
      justStarted: work.startedAt !== undefined && probes.now() - work.startedAt < START_LIMIT_MS,
      updatable: false,
    };
    const health = alone(seen) ? await probes.health(port, id) : null;
    const { state } = stateOf({ ...seen, health });
    const update =
      now && (state === 'off' || state === 'running')
        ? await askUpdate(probes, app.source.checkout, now.app.source.commit)
        : undefined;
    const { buttons } = stateOf({ ...seen, health, updatable: Boolean(update && app.build) });
    return {
      ...row,
      state,
      buttons,
      ...(changed ? { why: changed } : {}),
      ...(state === 'port-used' ? { usedBy: listeners.find((l) => l.pid !== loaded?.pid)?.command ?? null } : {}),
      ...(health ? { busy: health.busy, lastUse: health.lastUse } : loaded?.pid ? { busy: null } : {}),
      ...(update ? { update } : {}),
      ...(now && (state === 'not-answering' || state === 'unfinished' || work.didNotStart) ? { log: now.log } : {}),
      ...(work.didNotStart && (state === 'not-answering' || state === 'off') ? { didNotStart: true as const } : {}),
      ...(state === 'unfinished' ? { back: work.unfinished?.back } : {}),
      // An old failure says nothing once the app is another version, or no update is left to try.
      ...(work.failed && (state === 'unfinished' || (update && work.failed.from === entry.current))
        ? { failed: { why: work.failed.why, ...(work.failed.detail ? { detail: work.failed.detail } : {}) } }
        : {}),
    };
  } catch (e) {
    // launchd or lsof did not answer: nothing is proven, so nothing is offered.
    return { ...row, why: e instanceof Error ? e.message : 'This Mac did not answer.' };
  }
}

/** Every registered app with its state now. A base without launchd shows its websites only. */
export async function appRows(
  place: AppsPlace,
  probes: Probes = macProbes,
  platform: NodeJS.Platform = process.platform,
  work: (id: string) => AppWork | Promise<AppWork> | undefined = () => undefined,
): Promise<AppsAnswer> {
  const mac = platform === 'darwin';
  const rows = [...readApps(place.home).values()]
    .filter((e) => mac || e.kind === 'site')
    .map(async (e): Promise<AppRow> =>
      e.kind === 'site'
        ? { ...e, state: 'online', buttons: ['open'] }
        : appRow(place, probes, e, (await work(e.id)) ?? {}),
    );
  return { mac, apps: await Promise.all(rows) };
}
