/**
 * F-256-T18: the updater, plain code. Every hour it says for each app and service of this machine which commit runs, which
 * one is the newest on main with every check passed, and since when it is behind. It writes no second way to update: it
 * starts the update each one already has (`Unit.update`), one at a time, only for those the owner allowed
 * (`updatePolicy.targets`), outside the hours of the policy, and never while something would end. NERV's own update stays
 * the one of src/update-scheduler.ts. After every update, whoever started it, it looks whether all still works; if not it
 * brings the version before back, where the owner allowed it, and says so.
 */
import type { DatabaseSync } from 'node:sqlite';
import { atWorkText, clash } from './at-work.ts';
import { KeeperStore, type Found, type KeeperScope, type Reading } from './keeper.ts';
import { HourlyLook, KeeperProofs } from './keeper-proofs.ts';
import type { RunState, UnitView, UpdateRun } from './looks-view.ts';
import type { NoticeLevel } from './notice-levels.ts';
import { DEFAULT_UPDATE_SCHEDULE, isQuietHour, type AutoUpdatePolicy } from './update-policy.ts';
import { localParts } from './update-scheduler.ts';

export const UPDATER_SCHEDULE = 'nerv:updater';
const AT_MINUTE = 45;
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** An update that has not brought its commit by then did not work. */
const UPDATE_MS = 40 * MINUTE;
/** A queue that starts nothing says so after ten minutes: only then is it known that all goes on. */
const SETTLED_MS = 12 * MINUTE;
/** What is still wrong by then is not the restart any more. */
const GIVE_UP_MS = 25 * MINUTE;

/** What there was before an update: the projects of the Summary with their steps, and how many queues went on or stood. */
export interface Before {
  steps: Record<string, number>;
  moving: number;
  /** The queues that stand still for no reason that NERV knows. */
  idle: number;
  /** F-256-T72: the other bases that were on, each with whether all worked there; absent in an older reading. */
  bases?: Record<string, boolean>;
  /** F-256-T72: what was open (src/restart-kept.ts); absent in an older reading. */
  kept?: Record<string, string[]>;
  /** F-256-T72: which of the two was not read, and why: it is said after the update, and stops none. */
  unread?: string[];
}
export interface Unit {
  id: string;
  name: string;
  /** The project it is built from; absent: none NERV works on. */
  project?: string;
  /** Its name in `updatePolicy.targets`. */
  target: string;
  /** The commit that runs now, read from what runs. */
  running(): Promise<string>;
  /** The newest commit of its main with every check passed, and since when main has had newer code; null: not behind. */
  newest(running: string): Promise<{ commit: string; since: string | null }>;
  /** Why it cannot be updated by itself now, in words; null: nothing stands in the way. */
  hold(to: string): Promise<string | null>;
  /** Starts the update it already has. Absent: another part of NERV does it (NERV's own schedule). */
  update?(to: string): Promise<void>;
  /** Brings a commit before back. Absent: its own update already does that when the new version does not start. */
  back?(to: string): Promise<void>;
  /** What does not work after an update; an empty list: all does. Absent: the look at NERV and its pages. */
  look?(): Promise<string[]>;
  /** What else its update broke that the version before would not mend: it is said, and nothing goes back. */
  also?(before: Before, began: string): Promise<string[]>;
}
export interface UpdaterSources {
  units(): Promise<Unit[]>;
  now(): Promise<Before>;
  /** What does not work any more, compared with before. */
  look(before: Before): Promise<string[]>;
  /** What every queue lacks now, and whether a queue works. */
  lacking(): Promise<{ every: QueueLack | null; works: boolean }>;
  policy(): AutoUpdatePolicy;
  timeZone(): string;
  notify(message: string, level: NoticeLevel): void;
}

/** F-256-T35: what every queue can lack after an update that is no fault of the new version, and what the owner does. */
const LACKS = {
  'signed-out':
    'After the update no queue starts anything: their agents are signed out. Sign in with the command that each queue shows in the River, then press Pause, then Resume, on it.',
  'not-set-up':
    'After the update no queue starts anything: the agent or the project of their steps is not set up. Add what each queue names in the River to config.json; they then go on by themselves.',
  'github-unread':
    'After the update no queue starts anything: NERV cannot read GitHub. Run “gh auth status” in Terminal and sign in with “gh auth login” if it asks for it; they go on by themselves once GitHub answers.',
} as const;
export type QueueLack = keyof typeof LACKS;
export const QUEUE_LACKS = Object.keys(LACKS) as QueueLack[];

/** What a look read of a unit: the proof, read again at the next look. */
interface Read {
  name: string;
  running: string;
  newest: string;
  behind: string | null;
  hold: string | null;
}

const KIND = 'unit-version';
type Kind = typeof KIND;
const PREFIX = 'unit:';
const SCOPE: KeeperScope<Kind> = { prefix: PREFIX, looksAt: () => [{ id: KIND, look: 'hourly' }] };
/** Not a unit: where the state before an update is kept. */
const BEFORE = 'updater';
const short = (commit: string) => commit.slice(0, 9);
const reason = (e: unknown) => (e instanceof Error ? e.message : String(e)).split('\n')[0]!.slice(0, 200);

/** The policy with one app or service allowed or not; NERV's own switch and every other one stay as they are. */
export function withTarget(policy: AutoUpdatePolicy, target: string, allowed: boolean, now: Date): AutoUpdatePolicy {
  const others = policy.targets.filter((t) => t !== target);
  if (!allowed) return { ...policy, targets: others, enabled: policy.enabled && others.length > 0 };
  return {
    ...policy,
    enabled: true,
    // Switched off, the policy allowed nobody, whatever it named.
    targets: [...(policy.enabled ? others : []), target],
    channels: policy.channels.includes('main') ? policy.channels : [...policy.channels, 'main'],
    acceptedAt: policy.acceptedAt ?? now.toISOString(),
  };
}

export class Updater {
  private readonly db: DatabaseSync;
  private readonly sources: UpdaterSources;
  private readonly hourly: HourlyLook;
  private readonly store: KeeperStore<Kind>;
  private readonly proofs: KeeperProofs;

  constructor(db: DatabaseSync, sources: UpdaterSources) {
    this.db = db;
    this.sources = sources;
    this.hourly = new HourlyLook(db, { id: UPDATER_SCHEDULE, name: 'Updater', minute: AT_MINUTE }, () =>
      sources.timeZone(),
    );
    this.store = new KeeperStore(db, SCOPE);
    this.proofs = new KeeperProofs(db);
    db.exec(
      'CREATE TABLE IF NOT EXISTS updater_runs(id INTEGER PRIMARY KEY,unit TEXT NOT NULL,"from" TEXT NOT NULL,"to" TEXT NOT NULL,state TEXT NOT NULL,at TEXT NOT NULL,arrived TEXT,ended TEXT,why TEXT)',
    );
    if (!db.prepare("SELECT 1 FROM pragma_table_info('updater_runs') WHERE name='project'").get())
      db.exec('ALTER TABLE updater_runs ADD COLUMN project TEXT');
  }

  /** Why it does not start or go back now: its own reason, or who works in its project (src/at-work.ts). */
  private async holds(unit: Unit, to: string): Promise<string | null> {
    const own = await unit.hold(to).catch((e: unknown) => reason(e));
    const other = unit.project ? clash(this.db, { who: 'updater', repo: unit.project, pr: null }) : null;
    return own ?? (other ? `It waits: ${atWorkText(other)}.` : null);
  }

  private runs(where: string, ...args: string[]): UpdateRun[] {
    return this.db
      .prepare(`SELECT * FROM updater_runs WHERE ${where} ORDER BY id DESC`)
      .all(...args) as unknown as UpdateRun[];
  }
  private begin({ id: unit, project }: Unit, from: string, to: string, state: RunState, now: Date): UpdateRun {
    const at = now.toISOString();
    this.db
      .prepare('INSERT INTO updater_runs(unit,"from","to",state,at,arrived,project) VALUES(?,?,?,?,?,?,?)')
      .run(unit, from, to, state, at, state === 'looking' ? at : null, project ?? null);
    return this.runs('unit=?', unit)[0]!;
  }
  private set(run: UpdateRun, change: Partial<Pick<UpdateRun, 'state' | 'arrived' | 'ended' | 'why'>>): void {
    const { state, arrived, ended, why } = Object.assign(run, change);
    this.db
      .prepare('UPDATE updater_runs SET state=?,arrived=?,ended=?,why=? WHERE id=?')
      .run(state, arrived, ended, why, run.id);
  }
  private read(unit: string): Read | null {
    return (this.proofs.of(PREFIX + unit, KIND)?.read as Read | undefined) ?? null;
  }
  private allowed(unit: Pick<Unit, 'target'>): boolean {
    const policy = this.sources.policy();
    return policy.enabled && policy.targets.includes(unit.target);
  }

  /** One round. Only the active main base calls it. */
  async tick(now = new Date()): Promise<void> {
    const units = await this.sources.units();
    await this.lackOver(now);
    await this.arrivals(units, now);
    for (const run of this.runs('ended IS NULL')) await this.settle(run, units, now);
    await this.hourly.when(now, () => this.look(units, now));
    if (!this.runs('ended IS NULL').length) await this.start(units, now);
  }

  /** A service that runs another commit than at the last look was updated by somebody: that is looked after too. */
  private async arrivals(units: readonly Unit[], now: Date): Promise<void> {
    for (const unit of units) {
      const last = this.read(unit.id);
      if (unit.look || !last || this.runs('unit=? AND ended IS NULL', unit.id).length) continue;
      const running = await unit.running().catch(() => null);
      if (!running || running === last.running) continue;
      this.begin(unit, last.running, running, 'looking', now);
      this.proofs.keep(PREFIX + unit.id, KIND, now, { ...last, running });
    }
  }

  private told(): QueueLack | null {
    return (this.proofs.of(BEFORE, 'told')?.read as QueueLack | null | undefined) ?? null;
  }
  /** What was told is over once a queue works: another wait, as after a restart, does not say that it is. */
  private async lackOver(now: Date): Promise<void> {
    if (!this.told()) return;
    const read = await this.sources.lacking().catch(() => null); // not read: it may still last
    if (read?.works) this.proofs.keep(BEFORE, 'told', now, null);
  }
  /** The version stays: the owner is told what every queue lacks, once while it lasts. False when it was not read. */
  private async tellLack(now: Date): Promise<boolean> {
    const read = await this.sources.lacking().catch(() => null);
    if (read?.every && read.every !== this.told()) {
      this.sources.notify(LACKS[read.every], 'important');
      this.proofs.keep(BEFORE, 'told', now, read.every);
    }
    return read !== null;
  }

  private async settle(run: UpdateRun, units: readonly Unit[], now: Date): Promise<void> {
    const unit = units.find((u) => u.id === run.unit);
    const end = (state: RunState, why: string | null) => {
      this.set(run, { state, why, ended: now.toISOString() });
      const last = this.read(run.unit);
      if (last && state !== 'failed')
        this.proofs.keep(PREFIX + run.unit, KIND, now, {
          ...last,
          running: state === 'done' ? run.to : run.from,
          // It has the newest one now: until the next look nothing is left to start.
          behind: state === 'done' && run.to === last.newest ? null : last.behind,
        });
      const name = unit?.name ?? run.unit;
      if (state === 'undone')
        this.sources.notify(`${name} is back at ${short(run.from)}: with ${short(run.to)}, ${why}`, 'important');
      else if (state === 'failed')
        this.sources.notify(`The update of ${name} to ${short(run.to)} did not work: ${why}`, 'important');
    };
    if (!unit) return end('failed', 'it is not registered any more.');
    const before = this.proofs.of(BEFORE, 'before')?.read as Before | undefined;
    const beside = async () =>
      before && unit.also ? unit.also(before, run.at).catch((e: unknown) => [`${reason(e)}.`]) : [];
    /** An update that did not work can have taken something with it too. */
    const failed = async (why: string) => end('failed', [why, ...(await beside())].join(' '));
    const wanted = run.state === 'back' ? run.from : run.to;
    const running = await unit.running().catch(() => null);
    if (running !== wanted) {
      // Its own update put the version before back: it says so at once, the others only by the time that passes.
      const problems = run.state === 'updating' && unit.look ? await unit.look() : [];
      if (problems.length) await failed(problems.join(' '));
      else if (now.getTime() - Date.parse(run.arrived ?? run.at) > UPDATE_MS)
        await failed(`${run.why ? `${run.why} ` : ''}It still does not run ${short(wanted)}.`);
      return;
    }
    if (run.state === 'updating') this.set(run, { state: 'looking', arrived: now.toISOString() });
    const age = now.getTime() - Date.parse(run.arrived ?? run.at);
    if (!unit.look && age < SETTLED_MS) return;
    const problems = unit.look
      ? await unit.look()
      : await this.sources.look(before ?? { steps: {}, moving: 0, idle: 0 });
    if (!problems.length) {
      // Not read: asked again at the next round, until the time is up; it never stops a good update.
      if (!unit.look && !(await this.tellLack(now)) && age < GIVE_UP_MS) return;
      const lost = await beside();
      if (lost.length && age < GIVE_UP_MS) return;
      if (run.state === 'back') return end('undone', [run.why, ...lost].join(' '));
      if (!lost.length) return end('done', null);
      // This one works: the run ends well, or the version would never be tried again. The rest is said, and kept beside it.
      const said = lost.join(' ');
      this.sources.notify(
        `${unit.name} was updated to ${short(run.to)}, and something beside it is not well: ${said}`,
        'important',
      );
      return end('done', said);
    }
    if (age < GIVE_UP_MS) return;
    const why = problems.join(' ');
    if (run.state === 'back') return failed(`${run.why} The version before does not work either: ${why}`);
    if (!unit.back || !this.allowed(unit)) return failed(why);
    const hold = await unit.hold(run.from).catch((e: unknown) => reason(e));
    if (hold) {
      if (!run.why)
        this.sources.notify(`${unit.name} at ${short(run.to)}: ${why} It goes back once it can: ${hold}`, 'important');
      return this.set(run, { why });
    }
    this.set(run, { state: 'back', why, arrived: now.toISOString() });
    try {
      await unit.back(run.from);
    } catch (e) {
      await failed(`${why} It could not go back to ${short(run.from)}: ${reason(e)}`);
    }
  }

  private async look(units: readonly Unit[], now: Date): Promise<void> {
    this.store.only(units.map((u) => PREFIX + u.id));
    const asked: string[] = [];
    // The state to compare with after an update. Without it nothing is known of what an update of these could break.
    let lost: string | null = null;
    if (!this.runs('ended IS NULL').length)
      try {
        this.proofs.keep(BEFORE, 'before', now, await this.sources.now());
      } catch (e) {
        lost = `NERV's own pages were not read: ${reason(e)}`;
      }
    for (const unit of units) {
      let reading: Reading;
      let read: Read | null = null;
      try {
        this.allowed(unit); // what it may update cannot be read: then it updates nothing, and says so
        const running = await unit.running();
        const { commit, since } = await unit.newest(running);
        read = {
          name: unit.name,
          running,
          newest: commit,
          behind: since,
          hold: since ? await unit.hold(commit) : null,
        };
        reading = lost && !unit.look ? { unread: lost } : { found: this.found(unit, read, now) };
      } catch (e) {
        reading = { unread: `${unit.name}: ${reason(e)}` };
      }
      const { fresh } = this.store.keep(PREFIX + unit.id, { [KIND]: reading }, now);
      const behind = fresh.find((f) => f.subject === 'behind');
      if (behind && !this.allowed(unit)) asked.push(behind.what);
      if (read) this.proofs.keep(PREFIX + unit.id, KIND, now, read);
    }
    // Asked once while it lasts, all together: without the permission nothing restarts them.
    if (asked.length === 1) this.sources.notify(`${asked[0]} Update it, or allow its updates, in Health.`, 'info');
    else if (asked.length)
      this.sources.notify(`${asked.join(' ')} Update them, or allow their updates, in Health.`, 'info');
  }

  private found(unit: Unit, { running, newest, behind }: Read, now: Date): Found[] {
    const found: Found[] = [];
    if (behind && now.getTime() - Date.parse(behind) > DAY)
      found.push({
        subject: 'behind',
        what: `${unit.name} runs ${short(running)}; ${short(newest)} is on main and passed every check.`,
        clears: 'It runs that version.',
        since: behind,
      });
    const last = this.runs('unit=?', unit.id)[0];
    if (last && (last.state === 'failed' || last.state === 'undone') && behind)
      found.push({
        subject: 'update',
        what: `Its update to ${short(last.to)} did not work: ${last.why}`,
        clears: 'A newer version is on main, or you update it yourself.',
        since: last.ended ?? last.at,
      });
    return found;
  }

  private async start(units: readonly Unit[], now: Date): Promise<void> {
    const policy = this.sources.policy();
    const schedule = policy.schedule ?? DEFAULT_UPDATE_SCHEDULE;
    if (schedule.mode !== 'apply' || !policy.channels.includes('main')) return;
    if (isQuietHour(localParts(now, this.sources.timeZone()).hour, schedule)) return;
    for (const unit of units) {
      const read = this.read(unit.id);
      if (!unit.update || !this.allowed(unit) || !read?.behind) continue;
      // The same version is not tried twice by itself.
      if (this.triedBadly(unit.id, read.newest)) continue;
      if (await this.go(unit, read, now)) return;
    }
  }
  /** Whether that version was tried and did not work. */
  triedBadly(unit: string, commit: string): boolean {
    return this.runs(`unit=? AND "to"=? AND state IN ('failed','undone')`, unit, commit).length > 0;
  }

  /** Starts one update unless something stands in its way, which the page then says. */
  private async go(unit: Unit, read: Read, now: Date): Promise<boolean> {
    const hold = await this.holds(unit, read.newest);
    const at = this.store.lookedAt(PREFIX + unit.id, KIND);
    if (hold !== read.hold && at) this.proofs.keep(PREFIX + unit.id, KIND, new Date(at), { ...read, hold });
    if (hold) return false;
    const run = this.begin(unit, read.running, read.newest, 'updating', now);
    try {
      await unit.update!(read.newest);
    } catch (e) {
      this.set(run, { state: 'failed', why: reason(e), ended: now.toISOString() });
      this.sources.notify(`The update of ${unit.name} to ${short(run.to)} did not start: ${reason(e)}`, 'important');
    }
    return true;
  }

  /** The owner's press: this one now, whatever the permission and the hour; what stands in the way still does. */
  async once(id: string, now = new Date()): Promise<void> {
    const unit = await this.unit(id);
    const read = this.read(id);
    if (!unit.update) throw new Error('This one is not updated from here.');
    if (!read?.behind) throw new Error('No newer version that passed its checks is known.');
    if (this.runs('ended IS NULL').length) throw new Error('Another update is under way: wait for its end.');
    if (!(await this.go(unit, read, now))) throw new Error(this.read(id)?.hold ?? 'It cannot be updated now.');
  }
  /** One that is known now, or why not. */
  async unit(id: string): Promise<Unit> {
    const unit = (await this.sources.units()).find((u) => u.id === id);
    if (!unit) throw new Error('This app or service is not known.');
    return unit;
  }
  /** What the page shows. */
  async page(now = new Date()): Promise<UnitView[]> {
    const units = await this.sources.units();
    return this.view(now).flatMap((u) => {
      const unit = units.find((x) => x.id === u.id);
      return unit ? [{ ...u, allowed: this.allowed(unit), startable: !!unit.update }] : [];
    });
  }

  view(now = new Date()): Omit<UnitView, 'allowed' | 'startable'>[] {
    const proven = (name: string, _: Kind, at: string) => {
      const proof = this.proofs.of(name, KIND);
      return !!proof && proof.at >= at;
    };
    return this.hourly.views(this.store, [KIND], proven, now).map(({ name, looks }) => {
      const id = name.slice(PREFIX.length);
      const read = this.read(id);
      const last = this.runs('unit=?', id)[0];
      return {
        id,
        name: read?.name ?? id,
        running: read?.running ?? null,
        newest: read?.newest ?? null,
        behind: read?.behind ?? null,
        hold: read?.hold ?? null,
        look: looks[0]!,
        // What an update brought must still be what runs, as the last look read it.
        last: last ? { ...last, proven: last.state !== 'done' || read?.running === last.to } : null,
      };
    });
  }
}
