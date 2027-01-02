import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { localClock } from './brief.ts';
import { localInstant } from './dates.ts';
import { processGone, SELF } from './process-gone.ts';
import { transaction } from './sqlite-transaction.ts';

/** F-256-T03: the owner's general schedule: its store, its time rules and the decision to start a run. */
export type ScheduleWhen =
  | { once: { day: string; time: string } }
  | { daily: { time: string } }
  | { weekly: { days: number[]; time: string } }
  | { hourly: { minute: number } };
export type ScheduleJob =
  | { kind: 'request'; request: string }
  | { kind: 'check'; check: string }
  | { kind: 'code'; repo: string; instruction: string };
export interface ScheduleInput {
  name: string;
  job: ScheduleJob;
  when: ScheduleWhen;
  timeZone: string;
}
export interface ScheduleRow extends ScheduleInput {
  id: string;
  state: 'on' | 'paused' | 'finished';
  nextAt: string | null;
  created: string;
}
export interface RunContext {
  /** Only the active main base runs schedules. */
  mainBase: boolean;
  billing: 'subscription' | 'api';
  /** Share of the subscription's five-hour window used, 0 to 1; null when the reading is missing or old. */
  subscriptionShare: number | null;
  apiDaySpentUsd: number;
  apiDayUsd: number;
}
export interface ScheduleRun {
  scheduleId: string;
  slot: string;
  state: 'pending' | 'done' | 'failed' | 'interrupted' | 'skipped';
  reason: string | null;
  late: boolean;
  created: string;
}
export interface ScheduleDecision {
  schedule: string;
  name: string;
  slot: string;
  outcome: 'started' | 'skipped' | 'waiting';
  reason?: string;
  late: boolean;
  /** A request or a check only reads; a code job works on its own branch. */
  readOnly: boolean;
  job: ScheduleJob;
}

/** F-256-T12: the look of the project keepers (src/keeper-watch.ts), done by plain code: no model run is made for it. */
export const KEEPER_CHECK = 'project-keepers';
/** F-256-T16: the researcher's round (src/researcher.ts), which NERV wakes by itself too. */
export const RESEARCHER_CHECK = 'researcher';
/** F-258-T10: the estimator's weekly run (src/estimator.ts). */
export const ESTIMATOR_CHECK = 'estimator';
/** The schedules that are NERV's own: its code does the work, and nobody can add a second one. */
export const OWN_CHECKS: readonly string[] = [KEEPER_CHECK, RESEARCHER_CHECK, ESTIMATOR_CHECK];
/** The fixed list of checks NERV's own code offers (F-256-T07 adds its first). */
export const SCHEDULE_CHECKS = ['river-and-prs', KEEPER_CHECK, RESEARCHER_CHECK, ESTIMATOR_CHECK] as const;
export const MAX_SCHEDULES = 20;
const SHARE_LIMIT = 0.9;
const LATE_AFTER_MS = 2 * 60_000;
const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

const record = (value: unknown, what: string, allowed: string[]): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error(`Invalid schedule ${what}.`);
  const out = value as Record<string, unknown>;
  if (Object.keys(out).some((k) => !allowed.includes(k))) throw Error(`Unknown schedule ${what} field.`);
  return out;
};
const text = (value: unknown, what: string, max: number): string => {
  if (typeof value !== 'string' || !value.trim() || value.length > max)
    throw Error(`A schedule ${what} is 1 to ${max} characters.`);
  return value.trim();
};
const time = (value: unknown): string => {
  if (typeof value !== 'string' || !TIME.test(value)) throw Error('A schedule time is HH:MM, 00:00 to 23:59.');
  return value;
};
const minutesOf = (value: string) => Number(value.slice(0, 2)) * 60 + Number(value.slice(3, 5));
const addDays = (day: string, n: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const weekday = (day: string) => new Date(`${day}T00:00:00Z`).getUTCDay();

export function validateSchedule(value: unknown): ScheduleInput {
  const input = record(value, 'definition', ['name', 'job', 'when', 'timeZone']);
  const name = text(input.name, 'name', 60);
  if (typeof input.timeZone !== 'string') throw Error('A schedule needs a time zone.');
  try {
    localClock(new Date(0), input.timeZone);
  } catch {
    throw Error('Unknown schedule time zone.');
  }
  const j = record(input.job, 'job', ['kind', 'request', 'check', 'repo', 'instruction']);
  let job: ScheduleJob;
  if (j.kind === 'request') {
    record(j, 'job', ['kind', 'request']);
    job = { kind: 'request', request: text(j.request, 'request', 1000) };
  } else if (j.kind === 'check') {
    record(j, 'job', ['kind', 'check']);
    if (!SCHEDULE_CHECKS.includes(j.check as never)) throw Error('Unknown schedule check.');
    job = { kind: 'check', check: j.check as string };
  } else if (j.kind === 'code') {
    record(j, 'job', ['kind', 'repo', 'instruction']);
    job = {
      kind: 'code',
      repo: text(j.repo, 'repository', 100),
      instruction: text(j.instruction, 'instruction', 2000),
    };
  } else throw Error('Unknown schedule job kind.');
  const w = record(input.when, 'when', ['once', 'daily', 'weekly', 'hourly']);
  if (Object.keys(w).length !== 1) throw Error('Choose one schedule rule: once, hourly, daily or weekly.');
  let when: ScheduleWhen;
  if (w.once !== undefined) {
    const o = record(w.once, 'when', ['day', 'time']);
    const day = o.day;
    if (typeof day !== 'string' || !DAY.test(day) || new Date(`${day}T00:00:00Z`).toISOString().slice(0, 10) !== day)
      throw Error('A one-time schedule needs a real day, YYYY-MM-DD.');
    when = { once: { day, time: time(o.time) } };
  } else if (w.hourly !== undefined) {
    const { minute } = record(w.hourly, 'when', ['minute']);
    if (!Number.isInteger(minute) || (minute as number) < 0 || (minute as number) > 59)
      throw Error('An hourly schedule needs a minute, 0 to 59.');
    when = { hourly: { minute: minute as number } };
  } else if (w.daily !== undefined) {
    when = { daily: { time: time(record(w.daily, 'when', ['time']).time) } };
  } else {
    const o = record(w.weekly, 'when', ['days', 'time']);
    const days = o.days;
    if (
      !Array.isArray(days) ||
      !days.length ||
      days.some((d) => !Number.isInteger(d) || d < 0 || d > 6) ||
      new Set(days).size !== days.length
    )
      throw Error('A weekly schedule needs one or more different weekdays, 0 (Sunday) to 6.');
    when = { weekly: { days: [...(days as number[])].sort(), time: time(o.time) } };
  }
  return { name, job, when, timeZone: input.timeZone };
}

/** The instant of a local day and time; a time that does not exist that night is the first minute after the jump. */
function fire(day: string, at: string, timeZone: string): Date {
  const wanted = minutesOf(at);
  const guess = localInstant(day, wanted, timeZone);
  const seen = localClock(guess, timeZone);
  if (seen.date === day && seen.minutes === wanted) return guess;
  for (let m = -180; m <= 180; m++) {
    const t = new Date(guess.getTime() + m * 60_000);
    const k = localClock(t, timeZone);
    if (k.date > day || (k.date === day && k.minutes >= wanted)) return t;
  }
  return guess;
}
const timeOf = (when: Exclude<ScheduleWhen, { hourly: unknown }>): string =>
  'once' in when ? when.once.time : 'daily' in when ? when.daily.time : when.weekly.time;

/** The first run strictly after `after`; null when a one-time schedule's time has passed. */
export function nextRun(when: ScheduleWhen, after: Date, timeZone: string): Date | null {
  if ('once' in when) {
    const t = fire(when.once.day, when.once.time, timeZone);
    return t > after ? t : null;
  }
  if ('hourly' in when) {
    const minute = Math.floor(after.getTime() / 60_000);
    const wait = (when.hourly.minute - (localClock(after, timeZone).minutes % 60) + 60) % 60;
    return new Date((minute + (wait || 60)) * 60_000);
  }
  const start = localClock(after, timeZone).date;
  for (let i = 0; i < 9; i++) {
    const day = addDays(start, i);
    if ('weekly' in when && !when.weekly.days.includes(weekday(day))) continue;
    const t = fire(day, timeOf(when), timeZone);
    if (t > after) return t;
  }
  return null;
}

/**
 * How long a missed run can still run: a one-time one until it has run or is deleted (null), an hourly or weekly one
 * until its next time, a daily one until local midnight, as watches do.
 */
export function lateUntil(when: ScheduleWhen, planned: Date, timeZone: string): Date | null {
  if ('once' in when) return null;
  if ('weekly' in when || 'hourly' in when) return nextRun(when, planned, timeZone);
  return localInstant(addDays(localClock(planned, timeZone).date, 1), 0, timeZone);
}

/** The reason a code job may not start now, or null. Requests and checks cost nothing and are never stopped here. */
export function limitReason(job: ScheduleJob, ctx: RunContext): string | null {
  if (job.kind !== 'code') return null;
  if (ctx.billing === 'subscription') {
    if (ctx.subscriptionShare === null) return 'The subscription usage reading is missing or old, so the job waits.';
    if (ctx.subscriptionShare > SHARE_LIMIT)
      return `The subscription is at ${Math.round(ctx.subscriptionShare * 100)} % of its five-hour window; jobs wait past ${SHARE_LIMIT * 100} %.`;
    return null;
  }
  if (ctx.apiDaySpentUsd >= ctx.apiDayUsd) return `The paid API has used its ${ctx.apiDayUsd}-dollar limit for today.`;
  return null;
}

interface Stored {
  id: string;
  name: string;
  job: string;
  when_: string;
  time_zone: string;
  state: ScheduleRow['state'] | 'deleted';
  next_at: string | null;
  created: string;
}
const view = (r: Stored): ScheduleRow => ({
  id: r.id,
  name: r.name,
  job: JSON.parse(r.job) as ScheduleJob,
  when: JSON.parse(r.when_) as ScheduleWhen,
  timeZone: r.time_zone,
  state: r.state as ScheduleRow['state'],
  nextAt: r.next_at,
  created: r.created,
});

/** Beside a pending run: the process of NERV that works on it, and when that process started. */
const BEGUN = `begun by ${SELF.join(' ')}`;
/** So long the system is asked whether a round goes on, and a turn that is due waits; then it is said that nobody can tell. */
const UNKNOWN_MS = 3_600_000;
/** Beside a run that a stop cut off, until its role has heard of it. */
const CUT = 'cut off';
/** Why a run that a stop of NERV cut off has failed. */
export const CUT_OFF = 'NERV stopped while it worked';

export class Schedules {
  private readonly db: DatabaseSync;
  private readonly gone: typeof processGone;
  /** The rounds of which nobody can tell yet whether they go on: since when, and whether that was said. */
  private readonly unknown = new Map<string, { since: number; said: boolean }>();
  constructor(db: DatabaseSync, gone = processGone) {
    this.db = db;
    this.gone = gone;
    db.exec(`CREATE TABLE IF NOT EXISTS schedules(id TEXT PRIMARY KEY,name TEXT NOT NULL,job TEXT NOT NULL,when_ TEXT NOT NULL,time_zone TEXT NOT NULL,state TEXT NOT NULL,next_at TEXT,created TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS schedule_runs(schedule_id TEXT NOT NULL REFERENCES schedules(id),slot TEXT NOT NULL,state TEXT NOT NULL,reason TEXT,late INTEGER NOT NULL,created TEXT NOT NULL,PRIMARY KEY(schedule_id,slot));`);
  }

  add(value: unknown, now = new Date()): ScheduleRow {
    const input = validateSchedule(value);
    if ('hourly' in input.when) throw Error('The shortest interval of a schedule is a day.');
    if (input.job.kind === 'check' && OWN_CHECKS.includes(input.job.check))
      throw Error('NERV has that schedule already.');
    return transaction(this.db, () => {
      const live = this.db
        .prepare("SELECT count(*) AS n FROM schedules WHERE state IN ('on','paused') AND id LIKE 'sched:%'")
        .get() as { n: number };
      if (live.n >= MAX_SCHEDULES) throw Error(`There can be at most ${MAX_SCHEDULES} schedules.`);
      const next = nextRun(input.when, now, input.timeZone);
      if (!next) throw Error('That time has already passed.');
      const id = `sched:${randomUUID()}`;
      this.insert(id, input, next, now);
      return this.get(id)!;
    });
  }

  /**
   * F-256-T12: a schedule of NERV itself, made once under its own ID beside the owner's: paused it stays paused, and
   * deleted it is not made again (undefined).
   */
  keepOwn(id: `nerv:${string}`, value: ScheduleInput, now = new Date()): ScheduleRow | undefined {
    const input = validateSchedule(value);
    return transaction(this.db, () => {
      const next = nextRun(input.when, now, input.timeZone);
      if (next && !this.db.prepare('SELECT 1 FROM schedules WHERE id=?').get(id)) this.insert(id, input, next, now);
      return this.get(id);
    });
  }

  private insert(id: string, input: ScheduleInput, next: Date, now: Date): void {
    this.db
      .prepare("INSERT INTO schedules VALUES(?,?,?,?,?,'on',?,?)")
      .run(
        id,
        input.name,
        JSON.stringify(input.job),
        JSON.stringify(input.when),
        input.timeZone,
        next.toISOString(),
        now.toISOString(),
      );
  }

  private get(id: string): ScheduleRow | undefined {
    const row = this.db.prepare("SELECT * FROM schedules WHERE id=? AND state<>'deleted'").get(id) as unknown as
      Stored | undefined;
    return row && view(row);
  }

  list(): ScheduleRow[] {
    return (
      this.db.prepare("SELECT * FROM schedules WHERE state<>'deleted' ORDER BY rowid").all() as unknown as Stored[]
    ).map(view);
  }

  runs(): ScheduleRun[] {
    return (
      this.db
        .prepare('SELECT schedule_id,slot,state,reason,late,created FROM schedule_runs ORDER BY rowid')
        .all() as unknown as {
        schedule_id: string;
        slot: string;
        state: ScheduleRun['state'];
        reason: string | null;
        late: number;
        created: string;
      }[]
    ).map((r) => ({
      scheduleId: r.schedule_id,
      slot: r.slot,
      state: r.state,
      reason: r.reason,
      late: r.late === 1,
      created: r.created,
    }));
  }

  /** A paused schedule misses nothing: its next run is cleared and set again on resume. */
  pause(id: string): void {
    if (!this.get(id)) throw Error('Unknown schedule.');
    this.db.prepare("UPDATE schedules SET state='paused',next_at=NULL WHERE id=? AND state='on'").run(id);
  }

  resume(id: string, now = new Date()): ScheduleRow {
    return transaction(this.db, () => {
      const row = this.get(id);
      if (!row) throw Error('Unknown schedule.');
      if (row.state === 'finished') throw Error('That schedule has finished.');
      if (row.state === 'on') return row;
      const next = nextRun(row.when, now, row.timeZone);
      if (!next) throw Error('That time has already passed; ask for a new one.');
      this.db.prepare("UPDATE schedules SET state='on',next_at=? WHERE id=?").run(next.toISOString(), id);
      return this.get(id)!;
    });
  }

  /** A deleted schedule is kept hidden, so its past runs still have a name. */
  delete(id: string): void {
    if (!this.get(id)) throw Error('Unknown schedule.');
    this.db.prepare("UPDATE schedules SET state='deleted',next_at=NULL WHERE id=?").run(id);
  }

  /**
   * A run whose process has ended was cut off: it may have done part of its work, so it has failed and is never repeated.
   * Before anything is started, so that it holds no later turn. One that another process works on is left alone: the
   * scheduler and the roles are two processes, and during an update there are two NERVs. Gives the schedules with a run
   * of which the system is still asked.
   */
  private cutOff(): Set<string> {
    const asking = new Set<string>();
    const others = this.db
      .prepare(
        `SELECT r.schedule_id AS id,r.slot,r.reason,s.name FROM schedule_runs r JOIN schedules s ON s.id=r.schedule_id
         WHERE r.state='pending' AND r.reason LIKE 'begun by %' AND r.reason<>?`,
      )
      .all(BEGUN) as { id: string; slot: string; reason: string; name: string }[];
    for (const { id, slot, reason, name } of others) {
      const [pid = NaN, started = NaN] = reason.slice('begun by '.length).split(' ').map(Number);
      const gone = this.gone([pid, started]);
      if (gone)
        this.db
          .prepare(
            "UPDATE schedule_runs SET state='failed',reason=? WHERE schedule_id=? AND slot=? AND state='pending'",
          )
          .run(CUT, id, slot);
      const key = `${id} ${slot}`;
      if (gone !== null) {
        this.unknown.delete(key);
        continue;
      }
      const { since, said } = this.unknown.get(key) ?? { since: Date.now(), said: false };
      const over = Date.now() - since >= UNKNOWN_MS;
      this.unknown.set(key, { since, said: over });
      if (!over) asking.add(id);
      else if (!said)
        console.error(
          `${name}: whether its round of ${slot} still goes on cannot be read, so its next turns are skipped.`,
        );
    }
    return asking;
  }

  /** The runs of one of NERV's own schedules that this process is to do now, marked as begun, and those cut off since it last asked. */
  begin(id: string): { due: ScheduleRun[]; cut: ScheduleRun[] } {
    return transaction(this.db, () => {
      this.cutOff();
      const own = this.runs().filter((r) => r.scheduleId === id);
      const mark = this.db.prepare('UPDATE schedule_runs SET reason=? WHERE schedule_id=? AND state=? AND reason IS ?');
      mark.run(BEGUN, id, 'pending', null);
      mark.run(CUT_OFF, id, 'failed', CUT);
      return {
        due: own.filter((r) => r.state === 'pending' && (r.reason === null || r.reason === BEGUN)),
        cut: own.filter((r) => r.state === 'failed' && r.reason === CUT),
      };
    });
  }

  /** A run of a request or a check is a watch run: when that run has ended, so has this one. Needs `watch_runs`. */
  settle(): number {
    return Number(
      this.db
        .prepare(
          `UPDATE schedule_runs SET state=(SELECT CASE w.state WHEN 'done' THEN 'done' WHEN 'failed' THEN 'failed' ELSE 'interrupted' END FROM watch_runs w WHERE w.trigger_id=schedule_runs.schedule_id AND w.slot=schedule_runs.slot)
           WHERE state='pending' AND EXISTS (SELECT 1 FROM watch_runs w WHERE w.trigger_id=schedule_runs.schedule_id AND w.slot=schedule_runs.slot AND w.state NOT IN ('pending','running'))`,
        )
        .run().changes,
    );
  }

  finishRun(id: string, slot: string, state: 'done' | 'failed' | 'interrupted'): boolean {
    return (
      Number(
        this.db
          .prepare("UPDATE schedule_runs SET state=?,reason=NULL WHERE schedule_id=? AND slot=? AND state='pending'")
          .run(state, id, slot).changes,
      ) > 0
    );
  }

  /**
   * Starts what is due. A run is written once for its (schedule, time), so a second tick or a restart repeats nothing;
   * a run held by a limit writes nothing and waits. Only the active main base runs schedules.
   */
  tick(now: Date, ctx: RunContext): ScheduleDecision[] {
    if (!ctx.mainBase) return [];
    return transaction(this.db, () => {
      const asking = this.cutOff();
      const due = this.db
        .prepare("SELECT * FROM schedules WHERE state='on' AND next_at<=? ORDER BY next_at,rowid")
        .all(now.toISOString()) as unknown as Stored[];
      const out: ScheduleDecision[] = [];
      for (const stored of due) {
        const s = view(stored);
        const slots = [new Date(s.nextAt!)];
        // Missed past its time to catch up: skipped, and the latest time since then is looked at instead.
        const missed = lateUntil(s.when, slots[0]!, s.timeZone);
        if (missed && now >= missed) {
          let latest = slots[0]!;
          for (let t = nextRun(s.when, latest, s.timeZone); t && t <= now; t = nextRun(s.when, t, s.timeZone))
            latest = t;
          const end = lateUntil(s.when, latest, s.timeZone);
          if (latest > slots[0]! && end && now < end) slots.push(latest);
        }
        for (const planned of slots) this.decide(s, planned, now, ctx, out, asking.has(s.id));
      }
      return out;
    });
  }

  private decide(
    s: ScheduleRow,
    planned: Date,
    now: Date,
    ctx: RunContext,
    out: ScheduleDecision[],
    asking: boolean,
  ): void {
    const slot = planned.toISOString();
    const end = lateUntil(s.when, planned, s.timeZone);
    const late = now.getTime() - planned.getTime() >= LATE_AFTER_MS;
    const base = { schedule: s.id, name: s.name, slot, late, readOnly: s.job.kind !== 'code', job: s.job };
    let outcome: ScheduleDecision['outcome'] = 'started';
    let reason: string | undefined;
    if (end && now >= end) {
      outcome = 'skipped';
      reason = 'The run was missed and its time to catch up has passed.';
    } else if (this.db.prepare("SELECT 1 FROM schedule_runs WHERE schedule_id=? AND state='pending'").get(s.id)) {
      // One whose process may be gone is no reason yet to lose this turn: the next tick knows.
      outcome = asking ? 'waiting' : 'skipped';
      reason = 'The previous run is still running.';
    } else {
      reason = limitReason(s.job, ctx) ?? undefined;
      if (reason) outcome = 'waiting';
    }
    if (outcome === 'waiting') {
      this.db.prepare('UPDATE schedules SET next_at=? WHERE id=?').run(slot, s.id);
      out.push({ ...base, outcome, ...(reason ? { reason } : {}) });
      return;
    }
    this.db
      .prepare('INSERT OR IGNORE INTO schedule_runs VALUES(?,?,?,?,?,?)')
      .run(s.id, slot, outcome === 'started' ? 'pending' : 'skipped', reason ?? null, late ? 1 : 0, now.toISOString());
    const next = 'once' in s.when ? null : nextRun(s.when, now, s.timeZone);
    this.db
      .prepare('UPDATE schedules SET next_at=?,state=? WHERE id=?')
      .run(next?.toISOString() ?? null, next ? 'on' : 'finished', s.id);
    out.push({ ...base, outcome, ...(reason ? { reason } : {}) });
  }
}
