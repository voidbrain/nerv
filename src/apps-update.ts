import { spawn } from 'node:child_process';
import {
  chmodSync,
  closeSync,
  constants,
  existsSync,
  fsyncSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
} from 'node:fs';
import { cp } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import type { AppRow } from './app-row.ts';
import { launchctl, letGo } from './apps-launchctl.ts';
import { processStart, takeLock } from './apps-lock.ts';
import { START_LIMIT_MS, appRow, askLaunchd, macProbes, type AppWork, type Probes } from './apps-state.ts';
import {
  MadeFolders,
  UpdateFailed,
  flushFolder,
  isOpen,
  look,
  readRecord,
  timeName,
  updateFile,
  writeRecord,
  type UpdateRecord,
} from './apps-update-record.ts';
import {
  agentPath,
  appBase,
  changeApps,
  checkOwned,
  inspectApp,
  logApp,
  readApps,
  writeWhole,
  type AppsPlace,
  type MacApp,
} from './apps.ts';

const MINUTE = 60_000;
/** How long the app's build and a copy of its data may take. A stop has 30 seconds, a start one minute. */
const LIMITS = { build: 15 * MINUTE, copy: 5 * MINUTE };

export interface BuildRequest {
  args: string[];
  cwd: string;
  env: Record<string, string>;
  log: string;
  limit: number;
  /** Told the build's process number once it has started. */
  onStart?: (pid: number) => void;
}
/** Runs the app's build file in a process group of its own, which ends with it; true when it said it worked. */
export const runBuild = ({ args, cwd, env, log, limit, onStart }: BuildRequest): Promise<boolean> =>
  new Promise((done, fail) => {
    const out = openSync(log, 'w', 0o600);
    const child = spawn(process.execPath, args, { cwd, env, detached: true, stdio: ['ignore', out, out] });
    closeSync(out);
    if (child.pid) onStart?.(child.pid);
    const end = () => {
      try {
        if (child.pid) process.kill(-child.pid, 'SIGKILL');
      } catch {
        // nothing of it is left
      }
    };
    const timer = setTimeout(end, limit);
    child.once('error', (e) => {
      clearTimeout(timer);
      fail(e);
    });
    child.once('exit', (code) => {
      clearTimeout(timer);
      end();
      done(code === 0);
    });
  });

/** What a copy wrote is on the disk before anything relies on it. */
function flushTree(path: string): void {
  for (const e of readdirSync(path, { withFileTypes: true })) {
    const each = join(path, e.name);
    if (e.isDirectory()) flushTree(each);
    else if (e.isFile()) {
      const f = openSync(each, 'r');
      try {
        fsyncSync(f);
      } finally {
        closeSync(f);
      }
    }
  }
  flushFolder(path);
}
/** Into the empty folder `to`: an entry that exists there is an error, a link is copied as a link. */
async function copyFolder(from: string, to: string): Promise<void> {
  for (const name of readdirSync(from))
    await cp(join(from, name), join(to, name), {
      recursive: true,
      errorOnExist: true,
      force: false,
      preserveTimestamps: true,
      verbatimSymlinks: true,
      mode: constants.COPYFILE_FICLONE,
    });
  flushTree(to);
}

/** The launchd text with every value that is, or lies in, the old version folder moved to the new one. */
function movedAgent(text: string, from: string, to: string): string {
  const value = (v: string) => '<string>' + v.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  return text.replaceAll(value(from) + '/', () => value(to) + '/').replaceAll(value(from) + '<', () => value(to) + '<');
}

function setCurrent(place: AppsPlace, r: UpdateRecord): void {
  changeApps(place.home, (apps) => {
    const app = apps.get(r.id);
    if (app?.kind !== 'mac') throw new UpdateFailed('state', 'it is not registered');
    apps.set(r.id, { ...app, current: r.to, previous: r.from });
  });
}
/** Under the lock: the app was seen Running from the new version after its update was killed, so the update worked. */
export function keepNew(place: AppsPlace, id: string): void {
  const r = readRecord(place.home, id);
  if (r?.phase !== 'switch' && r?.phase !== 'try') return;
  setCurrent(place, r);
  writeRecord(place.home, { ...r, phase: 'done' });
}

const said = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const reason = (e: unknown): NonNullable<UpdateRecord['failed']> =>
  e instanceof UpdateFailed
    ? { why: e.why, ...(e.detail ? { detail: e.detail } : {}) }
    : { why: 'other', detail: said(e).slice(0, 300) };

export interface UpdateTools {
  probes: Probes;
  pause: (ms: number) => Promise<unknown>;
  build: (request: BuildRequest) => Promise<boolean>;
  copy: (from: string, to: string) => Promise<void>;
  limits: typeof LIMITS;
  /** Called between two steps, with the name of the one just done: tests end the job there. */
  between: (step: string) => Promise<void>;
}

/**
 * F-265-T07: one update, or one way back, of one app, in a launchd job of its own (docs/decisions/app-contract.md,
 * "Update"). It holds the app's lock from its first look to its last. Up to `switch` the installed app is only stopped
 * and started; what follows can be undone from the record alone, any number of times and without code of the app.
 */
export class UpdateJob {
  readonly #place: AppsPlace;
  readonly #tools: UpdateTools;

  constructor(place: AppsPlace, tools: Partial<UpdateTools> = {}) {
    this.#place = place;
    this.#tools = {
      probes: macProbes,
      pause: (ms) => wait(ms),
      build: runBuild,
      copy: copyFolder,
      limits: LIMITS,
      between: async () => {},
      ...tools,
    };
  }

  async run(id: string, what: 'update' | 'back'): Promise<void> {
    const lock = await takeLock(this.#place.home, id, 'update', this.#tools.probes);
    if (typeof lock === 'string') return this.#log(id, `${what} not begun: another ${lock} holds it`);
    try {
      const r = readRecord(this.#place.home, id);
      if (what === 'update') {
        if (r && isOpen(r.phase)) throw new UpdateFailed('state', 'its last update stopped halfway');
        if (r?.build) {
          await this.#endLeftBuild(r.build);
          delete r.build;
          writeRecord(this.#place.home, r);
        }
        await this.#update(this.#app(id));
      } else {
        if (!r || !isOpen(r.phase)) throw new UpdateFailed('state', 'there is nothing to put back');
        await this.#putBack({ ...r, failed: undefined });
      }
    } catch (e) {
      this.#log(id, `${what === 'back' ? 'not put back' : 'not updated'}: ${said(e)}`);
    } finally {
      lock.release();
    }
  }

  #log(id: string, line: string): void {
    logApp(this.#place.home, id, line, this.#tools.probes.now());
  }
  #app(id: string): MacApp {
    const app = readApps(this.#place.home).get(id);
    if (app?.kind !== 'mac') throw new UpdateFailed('state', 'it is not registered');
    return app;
  }
  #look(app: MacApp, work: AppWork = {}): Promise<AppRow> {
    return appRow(this.#place, this.#tools.probes, app, work);
  }
  #write(r: UpdateRecord, phase: UpdateRecord['phase']): Promise<void> {
    r.phase = phase;
    writeRecord(this.#place.home, r);
    return this.#tools.between(phase);
  }

  /** The app is off or runs, by the contract's proofs, and holds nothing unsaved. */
  async #ready(app: MacApp): Promise<AppRow> {
    const row = await this.#look(app);
    if (row.state !== 'off' && row.state !== 'running') throw new UpdateFailed('state', row.state);
    if (row.busy) throw new UpdateFailed('busy');
    return row;
  }

  async #update(app: MacApp): Promise<void> {
    const first = await this.#look(app);
    if (!first.update || !app.app.build) throw new UpdateFailed('state', 'no newer version that NERV can build');
    const now = this.#tools.probes.now();
    const r: UpdateRecord = {
      version: 1,
      id: app.id,
      phase: 'ask',
      startedAt: new Date(now).toISOString(),
      from: app.current,
      to: `versions/${first.update.newest}`,
      fromVersion: first.version ?? app.app.version,
      ...(app.previous ? { previous: app.previous } : {}),
      agent: readFileSync(agentPath(this.#place, app.id, app.app.runs), 'utf8'),
      ran: false,
      ownData: app.app.data === 'own',
      hadData: false,
      snapshot: `snapshots/${timeName(now)}`,
      aside: `data-set-aside-${timeName(now)}`,
    };
    let text: string;
    try {
      await this.#write(r, 'ask');
      await this.#ready(app);
      const made = new MadeFolders(this.#place, app.id);
      made.clean(app);
      await this.#build(app, r, made);
      await this.#stopAndCopy(app, r, made);
      text = this.#newAgent(app, r, r.to);
      const agent = agentPath(this.#place, app.id, app.app.runs);
      if (readFileSync(agent, 'utf8') !== r.agent) throw new UpdateFailed('changed', agent);
    } catch (e) {
      // Nothing of the installed app changed: it runs again if it ran.
      if (r.ran) await this.#start(app).catch(() => this.#log(app.id, 'it did not start again'));
      r.failed = reason(e);
      await this.#write(r, 'done');
      throw e;
    }
    try {
      await this.#switch(app, r, text);
    } catch (e) {
      r.failed = reason(e);
      this.#log(app.id, `the new version is taken back: ${said(e)}`);
      return this.#putBack(r);
    }
    setCurrent(this.#place, r);
    await this.#tools.between('apps.json');
    await this.#write(r, 'done');
    this.#log(app.id, `updated by a tap: from ${r.fromVersion} in ${r.from} to ${r.to}`);
    if (!r.ran) await this.#stop(app).catch(() => this.#log(app.id, 'it was off before its update, and did not stop'));
  }

  /** Ends a build process group left by a killed update job, only when both its number and start time still match. */
  async #endLeftBuild({ pid, started }: NonNullable<UpdateRecord['build']>): Promise<void> {
    if (!Number.isInteger(pid) || pid <= 1 || pid === process.pid || !started) return;
    const seen = await processStart(this.#tools.probes, pid).catch(() => null);
    if (seen !== started) return;
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      return;
    }
    for (let i = 0; i < 40; i++) {
      try {
        process.kill(-pid, 0);
      } catch {
        return;
      }
      await wait(50);
    }
  }

  async #build(app: MacApp, r: UpdateRecord, made: MadeFolders): Promise<void> {
    await this.#write(r, 'build');
    const base = appBase(this.#place, app.id);
    const folder = made.make(`${r.to}.new`, r.to);
    await this.#tools.between('made');
    const log = updateFile(this.#place.home, app.id, 'log');
    let ended = false;
    let recording: Promise<void> = Promise.resolve();
    const recordBuild = async (pid: number) => {
      if (!Number.isInteger(pid) || pid <= 1) return;
      const started = await processStart(this.#tools.probes, pid).catch(() => null);
      if (!started || ended) return;
      r.build = { pid, started };
      writeRecord(this.#place.home, r);
    };
    let worked: boolean;
    try {
      worked = await this.#tools.build({
        args: [join(base, r.from, app.app.build!), folder, r.to.slice('versions/'.length)],
        cwd: base,
        env: {
          HOME: this.#place.userHome,
          PATH: `${dirname(process.execPath)}:/usr/bin:/bin:/usr/sbin:/sbin`,
          LANG: 'en_US.UTF-8',
        },
        log,
        limit: this.#tools.limits.build,
        onStart: (pid) => {
          recording = recordBuild(pid).catch(() => {
            delete r.build;
          });
        },
      });
    } finally {
      ended = true;
      await recording;
      if (r.build) {
        delete r.build;
        writeRecord(this.#place.home, r);
      }
    }
    if (!worked) throw new UpdateFailed('build', log);
    this.#newAgent(app, r, `${r.to}.new`);
    made.finish(`${r.to}.new`, r.to);
    await this.#tools.between('built');
  }

  /**
   * The launchd text for the new version in `folder`, once that version passes every rule of a registration and is the
   * registered one but for its version and commit.
   */
  #newAgent(app: MacApp, r: UpdateRecord, folder: string): string {
    const base = appBase(this.#place, app.id);
    const text = movedAgent(r.agent, join(base, r.from), join(base, folder));
    let fingerprint: string;
    try {
      fingerprint = inspectApp(this.#place, app.id, app.app.runs, { text, folder }).fingerprint;
    } catch (e) {
      throw new UpdateFailed('different', said(e));
    }
    if (fingerprint !== app.fingerprint) throw new UpdateFailed('different');
    return text;
  }

  async #stopAndCopy(app: MacApp, r: UpdateRecord, made: MadeFolders): Promise<void> {
    const base = appBase(this.#place, app.id);
    r.ran = (await this.#ready(app)).state === 'running';
    await this.#write(r, 'stop');
    await this.#stop(app);
    await this.#tools.between('stopped');
    const data = join(base, 'data');
    if (r.ownData) {
      checkOwned(this.#place, data, true);
      r.hadData = Boolean(look(data));
    }
    await this.#write(r, 'copy');
    if (!r.hadData) return;
    const half = made.make(`${r.snapshot}.new`, r.snapshot);
    await this.#copy(data, half);
    await this.#tools.between('copied');
    made.finish(`${r.snapshot}.new`, r.snapshot);
  }
  /** What is still being copied after the limit ends with this process. */
  async #copy(from: string, to: string): Promise<void> {
    const timer = new AbortController();
    const limit = wait(this.#tools.limits.copy, undefined, { signal: timer.signal }).then(() => {
      throw new Error('it took too long');
    });
    try {
      await Promise.race([this.#tools.copy(from, to), limit]);
      chmodSync(to, look(from)!.mode & 0o755);
    } catch (e) {
      throw new UpdateFailed('copy', said(e));
    } finally {
      timer.abort();
      limit.catch(() => {}); // it was only stopped
    }
  }

  async #switch(app: MacApp, r: UpdateRecord, text: string): Promise<void> {
    r.switchedAt = new Date(this.#tools.probes.now()).toISOString();
    await this.#write(r, 'switch');
    writeWhole(agentPath(this.#place, app.id, app.app.runs), text);
    await this.#tools.between('switched');
    await this.#write(r, 'try');
    const back = { version: r.fromVersion, since: r.switchedAt };
    await this.#start(app, { unfinished: { phase: 'try', folder: r.to, back } });
  }

  /** Stopped, by launchd and by the port; else nothing goes on. */
  async #stop(app: MacApp): Promise<void> {
    const { probes, pause } = this.#tools;
    if (await askLaunchd(probes, this.#place.uid, app.id)) await launchctl(probes, this.#place, 'bootout', app);
    if (!(await letGo(probes, pause, this.#place, app, true))) throw new UpdateFailed('stop');
  }
  /** Loaded, and Running within a minute. */
  async #start(app: MacApp, work: AppWork = {}): Promise<void> {
    const { probes, pause } = this.#tools;
    const until = probes.now() + START_LIMIT_MS;
    if (!(await askLaunchd(probes, this.#place.uid, app.id))) await launchctl(probes, this.#place, 'bootstrap', app);
    await this.#tools.between('started');
    for (;;) {
      const row = await this.#look(app, work);
      if (row.state === 'running') return;
      if (probes.now() >= until) throw new UpdateFailed('try', row.log);
      await pause(500);
    }
  }

  /**
   * The version of before and its data in place again, from this record only. Each step looks at what is there, so it
   * can be killed anywhere and run again. The app must be stopped before any data is touched.
   */
  async #putBack(r: UpdateRecord): Promise<void> {
    const app = this.#app(r.id);
    const { between } = this.#tools;
    const base = appBase(this.#place, r.id);
    const agent = agentPath(this.#place, r.id, app.app.runs);
    const moved = movedAgent(r.agent, join(base, r.from), join(base, r.to));
    const [data, aside, snapshot] = [join(base, 'data'), join(base, r.aside), join(base, r.snapshot)];
    try {
      const text = existsSync(agent) ? readFileSync(agent, 'utf8') : undefined;
      if (text !== undefined && text !== r.agent && text !== moved) throw new UpdateFailed('changed', agent);
      if (!look(join(base, r.from, 'app.json'))) throw new UpdateFailed('missing', join(base, r.from));
      // Ended before the launchd file changed: the new version never ran, so what was saved since stays.
      if (r.phase === 'switch' && text === r.agent) r.setAside = true;
      const restored = r.setAside && look(data);
      if (r.hadData && !restored && !look(snapshot)) throw new UpdateFailed('missing', snapshot);
      for (const path of [data, aside, snapshot]) checkOwned(this.#place, path, true);
      const made = new MadeFolders(this.#place, r.id);

      await this.#write(r, 'back');
      await this.#stop(app);
      await between('back: stopped');
      if (app.app.runs === 'always' && text !== undefined) {
        // No login may start it before its data is back; its text is in the record.
        rmSync(agent);
        flushFolder(dirname(agent));
        await between('back: no login');
      }
      if (r.ownData && !r.setAside) {
        if (look(data) && !look(aside)) renameSync(data, aside);
        flushFolder(base);
        await between('back: aside');
        r.setAside = true;
        await this.#write(r, 'back');
      }
      if (r.hadData && !look(data)) {
        await this.#copy(snapshot, made.make('data.new', 'data'));
        await between('back: copied');
        made.finish('data.new', 'data');
        await between('back: data');
      }
      writeWhole(agent, r.agent);
      await between('back: file');
      const { previous: _previous, ...rest } = app;
      const before: MacApp = { ...rest, current: r.from, ...(r.previous ? { previous: r.previous } : {}) };
      changeApps(this.#place.home, (apps) => apps.set(r.id, before));
      await between('back: apps.json');
      if (r.ran) await this.#start(before).catch((e: unknown) => this.#log(r.id, `put back, but ${said(e)}`));
      await this.#write(r, 'done');
      this.#log(r.id, `put back to ${r.fromVersion} in ${r.from}`);
    } catch (e) {
      // It stays Update unfinished, and the card says what stopped the way back.
      r.failed = reason(e);
      writeRecord(this.#place.home, r);
      throw e;
    }
  }
}
