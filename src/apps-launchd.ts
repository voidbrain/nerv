import { setTimeout as wait } from 'node:timers/promises';
import type { AppRow } from './app-row.ts';
import { awakeSince, isIdle } from './apps-idle.ts';
import { takeLock, type AppOperation } from './apps-lock.ts';
import { START_LIMIT_MS, appRow, askLaunchd, macProbes, type AppWork, type Probes } from './apps-state.ts';
import { agentPath, appLabel, appPort, logApp, readApps, type AppsPlace, type MacApp } from './apps.ts';

/** What a start or a stop answers: an HTTP status, the app as it is now, and one sentence when it was refused. */
interface AppAnswer {
  status: number;
  row?: AppRow;
  error?: string;
}
const STOP_LIMIT_MS = 30_000;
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

  constructor(
    place: AppsPlace,
    probes: Probes = macProbes,
    pause: (ms: number) => Promise<unknown> = (ms) => wait(ms, undefined, { ref: false }),
  ) {
    this.place = place;
    this.probes = probes;
    this.#pause = pause;
  }

  work(id: string): AppWork {
    return { startedAt: this.#starting.get(id), didNotStart: this.#failed.has(id) };
  }
  #app(id: string): MacApp | undefined {
    const entry = readApps(this.place.home).get(id);
    return entry?.kind === 'mac' ? entry : undefined;
  }
  async row(id: string): Promise<AppRow | undefined> {
    const app = this.#app(id);
    return app && appRow(this.place, this.probes, app, this.work(id));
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
      return app ? await act(app, await appRow(this.place, this.probes, app, this.work(id))) : UNKNOWN;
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
    const domain = `gui/${this.place.uid}`;
    const args =
      verb === 'bootstrap'
        ? [verb, domain, agentPath(this.place, app.id, app.app.runs)]
        : [verb, `${domain}/${appLabel(app.id)}`];
    // No answer in time is no result: the look afterwards decides.
    return this.probes.run('/bin/launchctl', args).catch(() => ({ status: -1 }));
  }
  #log(id: string, what: string): void {
    logApp(this.place.home, id, what, this.probes.now());
  }

  /** True when launchd no longer lists the label and, if `quiet`, the port accepts no connection. */
  async #letGo(app: MacApp, quiet: boolean): Promise<boolean> {
    const until = this.probes.now() + STOP_LIMIT_MS;
    for (;;) {
      const loaded = await askLaunchd(this.probes, this.place.uid, app.id).catch(() => undefined);
      if (loaded === null && !(quiet && (await this.probes.connects(appPort(app.app.address))))) return true;
      if (this.probes.now() >= until) return false;
      await this.#pause(500);
    }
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
      if (left?.pid) return { status: 200, row: await appRow(this.place, this.probes, app, this.work(id)) };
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
      return { status: 202, row: await appRow(this.place, this.probes, app, this.work(id)) };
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
      let now = await appRow(this.place, this.probes, app, this.work(id));
      const done = gone || (now.state === 'port-used' && !now.buttons.includes('stop'));
      if (done) {
        this.#starting.delete(id);
        this.#failed.delete(id);
        now = await appRow(this.place, this.probes, app, this.work(id));
      }
      const why = how.by === 'tap' ? 'by a tap' : 'after its time without use';
      // The idle stop tries every minute, so src/apps-idle.ts writes its failures, once.
      if (done || how.by === 'tap') this.#log(id, `${done ? 'stopped' : 'did not stop'} ${why}: ${now.state}`);
      return done ? { status: 200, row: now } : { status: 502, row: now, error: 'It did not stop in 30 seconds.' };
    });
  }
}
