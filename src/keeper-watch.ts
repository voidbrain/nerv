/**
 * F-256-T12: what wakes the project keepers. The schedule store (F-256-T03) starts a look every hour, which the owner
 * can pause as any schedule; a main that moved in the live index's clones, which is a merge, wakes that project's
 * keeper between two hours. The look is plain code, so no model run is made for it. Plain TypeScript.
 */
import type { DatabaseSync } from 'node:sqlite';
import { localClock } from './brief.ts';
import { KeeperStore, type KeeperProject, type ProjectReadings } from './keeper.ts';
import { looksAt } from './keeper-duties.ts';
import { KEEPER_CHECK, RIVER_CHECK, Schedules } from './schedules.ts';

export interface KeeperReaders {
  /** Reads the live index again, and names its projects; not `complete` when it did not answer. */
  projects(): Promise<{ projects: string[]; complete: boolean }>;
  main(project: string): Promise<string | null>;
  look(project: string, options: { night: boolean }): Promise<ProjectReadings>;
}

const OWN_SCHEDULE = 'nerv:project-keepers';
const MORNING_SCHEDULE = 'nerv:morning-keeper-check';
const AT_MINUTE = 30;
/** The nightly look is the first one after this local hour. */
const NIGHT_FROM_MINUTES = 2 * 60;

export class KeeperWatch {
  private readonly schedules: Schedules;
  private readonly store: KeeperStore;
  private readonly readers: KeeperReaders;
  private readonly timeZone: () => string;
  private projects: string[] | undefined;
  /** Each project's main at its last look or, after a start, when it was first seen: the next hour looks at the rest. */
  private readonly mains = new Map<string, string>();

  constructor(db: DatabaseSync, readers: KeeperReaders, timeZone: () => string) {
    this.schedules = new Schedules(db);
    this.store = new KeeperStore(db);
    this.readers = readers;
    this.timeZone = timeZone;
  }

  view(now = new Date()): KeeperProject[] {
    return this.store.view(now);
  }

  /** Does the look that is due, or that of the projects whose main moved. Only the active main base calls it. */
  async tick(now = new Date()): Promise<void> {
    const own = this.schedules.keepOwn(
      OWN_SCHEDULE,
      {
        name: 'Project keepers',
        job: { kind: 'check', check: KEEPER_CHECK },
        when: { hourly: { minute: AT_MINUTE } },
        timeZone: this.timeZone(),
      },
      now,
    );
    // F-256-T07: the morning check is made paused: it runs only once the owner has turned it on.
    this.schedules.keepOwn(
      MORNING_SCHEDULE,
      {
        name: 'Morning keeper check',
        job: { kind: 'check', check: RIVER_CHECK },
        when: { daily: { time: '08:00' } },
        timeZone: this.timeZone(),
      },
      now,
      true,
    );
    const due = this.schedules.runs().filter((r) => r.scheduleId === OWN_SCHEDULE && r.state === 'pending');
    if (due.length) {
      const { projects: named, complete } = await this.readers.projects();
      if (complete) this.store.only(named);
      // Without the index, the projects known before are looked at too, so that they say that they are not read.
      const projects = complete ? named : [...new Set([...named, ...this.store.projects()])];
      this.projects = projects;
      for (const project of projects) await this.look(project, now, true);
      for (const run of due) this.schedules.finishRun(run.scheduleId, run.slot, 'done');
      return;
    }
    if (own?.state !== 'on') return;
    this.projects ??= (await this.readers.projects()).projects;
    const moved: string[] = [];
    for (const project of this.projects) {
      const main = await this.readers.main(project);
      const before = this.mains.get(project);
      if (main && !before) this.mains.set(project, main);
      else if (main && main !== before) moved.push(project);
    }
    if (!moved.length) return;
    await this.readers.projects();
    for (const project of moved) await this.look(project, now, false);
  }

  private async look(project: string, now: Date, hourly: boolean): Promise<void> {
    const duties = looksAt(project);
    const nightly = duties.find((d) => d.look === 'nightly');
    const night = hourly && !!nightly && this.nightDue(this.store.lookedAt(project, nightly.id), now);
    const main = await this.readers.main(project);
    let readings: ProjectReadings;
    try {
      readings = await this.readers.look(project, { night });
    } catch (e) {
      const unread = `The look failed: ${e instanceof Error ? e.message.slice(0, 200) : String(e)}`;
      readings = Object.fromEntries(
        duties.filter((d) => d.look === 'hourly' || night).map((d) => [d.id, { unread }]),
      ) as ProjectReadings;
    }
    this.store.keep(project, readings, now);
    if (main) this.mains.set(project, main);
  }

  private nightDue(last: string | null, now: Date): boolean {
    const here = localClock(now, this.timeZone());
    if (here.minutes < NIGHT_FROM_MINUTES) return false;
    if (!last) return true;
    const then = localClock(new Date(last), this.timeZone());
    return then.date < here.date || then.minutes < NIGHT_FROM_MINUTES;
  }
}
