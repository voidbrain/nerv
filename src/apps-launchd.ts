import { existsSync, readFileSync } from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';
import type { AppRow, AppsAnswer } from './app-row.ts';
import { awakeSince, isIdle } from './apps-idle.ts';
import { launchctl, letGo } from './apps-launchctl.ts';
import { lockHolder, takeLock, type AppOperation } from './apps-lock.ts';
import { START_LIMIT_MS, appRow, appRows, askLaunchd, macProbes, type AppWork, type Probes } from './apps-state.ts';
import { isOpen, jobLabel, readRecord, updateFile, updateWork, writeJob } from './apps-update-record.ts';
import { keepNew } from './apps-update.ts';
import { logApp, readApps, type AppsPlace, type MacApp } from './apps.ts';

/** What a start or a stop answers: an HTTP status, the app as it is now, and one sentence when it was refused. */
interface AppAnswer {
  status: number;
  row?: AppRow;
  error?: string;
}
const JOB_LIMIT_MS = 15_000;
const HELD: Record<AppOperation, string> = {
  start: 'NERV is starting it.',
  stop: 'NERV is stopping it.',
  update: 'An update is running.',
};
const UNKNOWN: AppAnswer = { status: 404, error: 'No app with that id on this Mac.' };

function refusal(row: AppRow): string {
  if (row.state === 'port-used') return `Its port is used by ${row.usedBy ?? 'another program'}.`;
  if (row.state === 'changed') return 'It changed: register it again with nerv apps add.';
  return `It is ${row.state.replaceAll('-', ' ')}.`;
}

/**
 * F-265-T04: starts and stops a registered app through launchd (docs/decisions/app-contract.md, "Start, Stop, idle
 * stop"). The label and the file come from the registration; what launchctl answers is never taken as proof: NERV looks
 * again. It ends no other program.
 */
export class AppRunner {
  readonly place: AppsPlace;
  readonly probes: Probes;
  readonly #pause: (ms: number) => Promise<unknown>;
  /** Apps NERV started that have not answered yet, with the time of the start. */
  readonly #starting = new Map<string, number>();
  readonly #failed = new Set<string>();
  readonly #watches = new Set<Promise<void>>();
  readonly #launching = new Set<string>();
  readonly #unread = new Set<string>();

  constructor(
    place: AppsPlace,
    probes: Probes = macProbes,
    pause: (ms: number) => Promise<unknown> = (ms) => wait(ms, undefined, { ref: false }),
  ) {
    this.place = place;
    this.probes = probes;
    this.#pause = pause;
  }

  async work(id: string): Promise<AppWork> {
    const update = await updateWork(this.place, this.probes, id);
    return { startedAt: this.#starting.get(id), didNotStart: this.#failed.has(id), ...update };
  }
  #app(id: string): MacApp | undefined {
    const entry = readApps(this.place.home).get(id);
    return entry?.kind === 'mac' ? entry : undefined;
  }
  async row(id: string): Promise<AppRow | undefined> {
    const app = this.#app(id);
    return app && this.#look(app);
  }
  async #look(app: MacApp): Promise<AppRow> {
    return appRow(this.place, this.probes, app, await this.work(app.id));
  }
  /** Every registered app now. A killed update whose new version runs is counted as done at this look. */
  async rows(platform: NodeJS.Platform): Promise<AppsAnswer> {
    const answer = await appRows(this.place, this.probes, platform, (id) => this.work(id));
    for (const { id, kind, state } of answer.apps)
      if (kind === 'mac' && state === 'running' && isOpen(readRecord(this.place.home, id)?.phase ?? 'done'))
        try {
          await this.#locked(id, 'start', async (_, row) => ({ status: 200, row }));
          this.#unread.delete(id);
        } catch (e) {
          // One app's trouble hides no other app; the page asks often, so it is written once.
          if (!this.#unread.has(id)) this.#log(id, `not looked at: ${e instanceof Error ? e.message : String(e)}`);
          this.#unread.add(id);
        }
    return answer;
  }
  /** Resolves when every start has its result. */
  async settled(): Promise<void> {
    await Promise.all(this.#watches);
  }

  async #locked(
    id: string,
    operation: AppOperation,
    act: (app: MacApp, row: AppRow) => Promise<AppAnswer>,
  ): Promise<AppAnswer> {
    if (!this.#app(id)) return UNKNOWN;
    const lock = await takeLock(this.place.home, id, operation, this.probes);
    if (typeof lock === 'string') return { status: 409, error: HELD[lock], row: await this.row(id) };
    try {
      // Read again under the lock: the registration may have changed between.
      const app = this.#app(id);
      if (!app) return UNKNOWN;
      const row = await this.#look(app);
      // Before anything else: once it is stopped, nothing would show that the killed update had worked.
      if (row.state === 'running') keepNew(this.place, id);
      return await act(app, row);
    } finally {
      // The operation is done: a lock that cannot be read or removed now must not make its answer an error.
      try {
        lock.release();
      } catch (e) {
        this.#log(id, `its lock stays: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  }
  #launchctl(verb: 'bootstrap' | 'bootout', app: MacApp): Promise<{ status: number }> {
    return launchctl(this.probes, this.place, verb, app);
  }
  #log(id: string, what: string): void {
    logApp(this.place.home, id, what, this.probes.now());
  }

  #letGo(app: MacApp, quiet: boolean): Promise<boolean> {
    return letGo(this.probes, this.#pause, this.place, app, quiet);
  }

  #unused({ state, runs, busy, lastUse, idleMinutes }: AppRow, lookedAt: number): boolean {
    const now = this.probes.now();
    if (state !== 'running' || runs !== 'on-demand' || busy !== false || !lastUse || !idleMinutes) return false;
    return awakeSince(lookedAt, now) && isIdle({ busy, lastUse }, idleMinutes, now);
  }

  /** Loads the app and answers at once; its result comes with the row, at most a minute later. */
  start(id: string): Promise<AppAnswer> {
    return this.#locked(id, 'start', async (app, row) => {
      if (row.state === 'running' || row.state === 'starting') return { status: 200, row };
      if (row.state !== 'off') return { status: 409, row, error: refusal(row) };
      // An on-demand app that ended by itself is still in launchd's list.
      const left = await askLaunchd(this.probes, this.place.uid, id);
      if (left?.pid) return { status: 200, row: await this.#look(app) };
      if (left) {
        await this.#launchctl('bootout', app);
        if (!(await this.#letGo(app, false)))
          return { status: 502, row, error: 'launchd does not let go of its last run.' };
      }
      this.#failed.delete(id);
      const { status } = await this.#launchctl('bootstrap', app);
      if (status !== 0 && !(await askLaunchd(this.probes, this.place.uid, id).catch(() => null))) {
        this.#log(id, 'started by a tap: launchd did not load it');
        return { status: 502, row, error: 'launchd did not load it.' };
      }
      const at = this.probes.now();
      this.#starting.set(id, at);
      const watch = this.#watch(id, at).finally(() => this.#watches.delete(watch));
      this.#watches.add(watch);
      return { status: 202, row: await this.#look(app) };
    });
  }

  async #watch(id: string, at: number): Promise<void> {
    const result = (what: string) => this.#log(id, `started by a tap: ${what}`);
    for (;;) {
      await this.#pause(1_000);
      const row = await this.row(id).catch(() => undefined);
      if (this.#starting.get(id) !== at) return result('stopped before it answered');
      if (row?.state !== 'running' && this.probes.now() - at < START_LIMIT_MS) continue;
      this.#starting.delete(id);
      if (row?.state === 'running') return result('running');
      this.#failed.add(id);
      return result('did not start');
    }
  }

  /**
   * Stops the app and says so only when it is proven. A busy app needs the owner's second yes, `anyway`. The idle stop
   * (F-265-T06) has no such yes: it needs an on-demand app that runs, still unused, on a Mac awake since `lookedAt`.
   */
  stop(id: string, how: { by: 'tap'; anyway?: boolean } | { by: 'idle'; lookedAt: number }): Promise<AppAnswer> {
    return this.#locked(id, 'stop', async (app, row) => {
      if (how.by === 'idle' && !this.#unused(row, how.lookedAt)) return { status: 409, row, error: 'It is in use.' };
      const anyway = how.by === 'tap' && how.anyway === true;
      if (row.state === 'off') return { status: 200, row };
      if (!row.buttons.includes('stop')) return { status: 409, row, error: refusal(row) };
      if (row.busy && !anyway) return { status: 409, row, error: `${row.name} has something unsaved.` };
      if (row.busy === null && row.state !== 'starting' && !anyway)
        return { status: 409, row, error: `NERV cannot tell whether ${row.name} has something unsaved.` };
      await this.#launchctl('bootout', app);
      // Another program on the port is not NERV's to wait for; the row names it.
      const gone = await this.#letGo(app, row.state !== 'port-used');
      let now = await this.#look(app);
      const done = gone || (now.state === 'port-used' && !now.buttons.includes('stop'));
      if (done) {
        this.#starting.delete(id);
        this.#failed.delete(id);
        now = await this.#look(app);
      }
      const why = how.by === 'tap' ? 'by a tap' : 'after its time without use';
      // The idle stop tries every minute, so src/apps-idle.ts writes its failures, once.
      if (done || how.by === 'tap') this.#log(id, `${done ? 'stopped' : 'did not stop'} ${why}: ${now.state}`);
      return done ? { status: 200, row: now } : { status: 502, row: now, error: 'It did not stop in 30 seconds.' };
    });
  }

  /** Starts the job of an update or a way back, and answers once it holds the app's lock or has ended. */
  async update(id: string, what: 'update' | 'back'): Promise<AppAnswer> {
    const { home, uid } = this.place;
    const app = this.#app(id);
    if (!app) return UNKNOWN;
    if (this.#launching.has(id)) return { status: 409, row: await this.#look(app), error: HELD.update };
    this.#launching.add(id);
    try {
      const held = await lockHolder(home, id, this.probes);
      const row = await this.#look(app);
      if (held) return { status: 409, row, error: HELD[held] };
      if (!row.buttons.includes(what)) return { status: 409, row, error: refusal(row) };
      if (what === 'update' && row.busy) return { status: 409, row, error: `${row.name} has something unsaved.` };
      const file = updateFile(home, id, 'json');
      const seen = () => (existsSync(file) ? readFileSync(file, 'utf8') : '');
      const before = seen();
      const run = (...args: string[]) => this.probes.run('/bin/launchctl', args).catch(() => ({ status: -1 }));
      const until = this.probes.now() + JOB_LIMIT_MS;
      // A job that ended stays in launchd's list; one that lives is never ended.
      for (let left; (left = await askLaunchd(this.probes, uid, id, jobLabel(id))); await this.#pause(200)) {
        if (left.pid) return { status: 409, row, error: HELD.update };
        if (this.probes.now() >= until)
          return { status: 502, row, error: 'launchd does not let go of its last update.' };
        await run('bootout', `gui/${uid}/${jobLabel(id)}`);
      }
      await run('bootstrap', `gui/${uid}`, writeJob(home, id, what));
      while (this.probes.now() < until) {
        if ((await lockHolder(home, id, this.probes)) === 'update' || seen() !== before)
          return { status: 202, row: await this.#look(app) };
        await this.#pause(200);
      }
      this.#log(id, `${what} asked by a tap: its job did not begin in ${JOB_LIMIT_MS / 1000} seconds`);
      return { status: 502, row, error: 'It has not begun yet. This Mac may be busy: it may still start.' };
    } finally {
      this.#launching.delete(id);
    }
  }
}
