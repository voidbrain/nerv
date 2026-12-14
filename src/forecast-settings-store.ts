/**
 * F-170-T10: the forecast settings the owner saves (queues, hours a day, the night queue, the kept sessions; F-186-T02:
 * days off, holidays and emptied evenings; F-170-T25: each queue's provider and a plan upgrade) in NERV's
 * SQLite, so the Mac, the phone and the service read one calendar. Operational state, not git. Plain TypeScript.
 */
import type { DatabaseSync } from 'node:sqlite';
import type { ForecastSettings } from './forecast.ts';
import { MAX_QUEUES, parseQueueRuns } from './queue-runs.ts';
import { PROVIDERS, type Provider } from './provider-allowance.ts';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const MAX_KEPT = 2000;
const KEYS = new Set([
  'queues',
  'hoursPerDay',
  'night',
  'confirmed',
  'times',
  'off',
  'weeklyOff',
  'holidays',
  'emptied',
  'runs',
  'providers',
  'upgrade',
]);
const inRange = (v: unknown, lo: number, hi: number) =>
  typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi;

/** Saved forecast settings, checked: each key optional, every value in its range. */
export function parseForecastSettings(value: unknown): Partial<ForecastSettings> {
  const v = value as Record<string, unknown> | null;
  if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).some((k) => !KEYS.has(k)))
    throw new Error(
      'Forecast settings take queues, hoursPerDay, night, confirmed, times, off, weeklyOff, holidays, emptied, runs, providers and upgrade.',
    );
  const out: Partial<ForecastSettings> = {};
  if (v.queues !== undefined) {
    if (!Number.isInteger(v.queues) || !inRange(v.queues, 1, 8))
      throw new Error('queues is a whole number from 1 to 8.');
    out.queues = v.queues as number;
  }
  if (v.hoursPerDay !== undefined) {
    if (!inRange(v.hoursPerDay, 0.5, 24)) throw new Error('hoursPerDay is from 0.5 to 24.');
    out.hoursPerDay = v.hoursPerDay as number;
  }
  if (v.night !== undefined) {
    const n = v.night as Record<string, unknown> | null;
    if (n === null) out.night = null;
    else if (
      !n ||
      typeof n !== 'object' ||
      Object.keys(n).some((k) => k !== 'hours' && k !== 'model') ||
      !inRange(n.hours, 0.5, 10) ||
      typeof n.model !== 'string' ||
      !n.model.trim() ||
      n.model.length > 60
    )
      throw new Error('night is null, or hours from 0.5 to 10 and a model name of up to 60 characters.');
    else out.night = { hours: n.hours as number, model: n.model.trim() };
  }
  if (v.confirmed !== undefined) {
    const c = v.confirmed as Record<string, unknown> | null;
    if (!c || typeof c !== 'object' || Array.isArray(c) || Object.keys(c).length > MAX_KEPT)
      throw new Error(`confirmed holds at most ${MAX_KEPT} kept sessions.`);
    for (const [id, day] of Object.entries(c))
      if (!id || id.length > 200 || typeof day !== 'string' || !DAY.test(day))
        throw new Error('A kept session is a step id and a YYYY-MM-DD day.');
    out.confirmed = c as Record<string, string>;
  }
  // F-170-T30: a kept step's session time of day.
  if (v.times !== undefined) {
    const c = v.times as Record<string, unknown> | null;
    if (
      !c ||
      typeof c !== 'object' ||
      Array.isArray(c) ||
      Object.keys(c).length > MAX_KEPT ||
      Object.entries(c).some(([id, time]) => !id || id.length > 200 || typeof time !== 'string' || !TIME.test(time))
    )
      throw new Error(`times maps at most ${MAX_KEPT} step ids to an HH:MM time of day.`);
    out.times = c as Record<string, string>;
  }
  // F-186-T02: days off and holidays as day -> true or false; at most six weekdays off; emptied evenings as days.
  for (const key of ['off', 'holidays'] as const) {
    if (v[key] === undefined) continue;
    const m = v[key] as Record<string, unknown> | null;
    if (
      !m ||
      typeof m !== 'object' ||
      Array.isArray(m) ||
      Object.keys(m).length > MAX_KEPT ||
      Object.entries(m).some(([day, on]) => !DAY.test(day) || typeof on !== 'boolean')
    )
      throw new Error(`${key} maps YYYY-MM-DD days to true or false, at most ${MAX_KEPT}.`);
    out[key] = m as Record<string, boolean>;
  }
  if (v.weeklyOff !== undefined) {
    const w = v.weeklyOff;
    if (
      !Array.isArray(w) ||
      w.length > 6 ||
      new Set(w).size !== w.length ||
      w.some((d) => !Number.isInteger(d) || !inRange(d, 0, 6))
    )
      throw new Error('weeklyOff lists up to six different weekdays, 0 Sunday to 6 Saturday.');
    out.weeklyOff = w as number[];
  }
  if (v.emptied !== undefined) {
    const e = v.emptied;
    if (!Array.isArray(e) || e.length > MAX_KEPT || e.some((d) => typeof d !== 'string' || !DAY.test(d)))
      throw new Error(`emptied lists at most ${MAX_KEPT} YYYY-MM-DD days.`);
    out.emptied = e as string[];
  }
  // F-185-T10: the queues added with their runner, model, start and length.
  if (v.runs !== undefined) out.runs = parseQueueRuns(v.runs);
  // F-170-T25: each queue's provider, and a plan upgrade for chosen weeks.
  const isProvider = (p: unknown): p is Provider => PROVIDERS.includes(p as Provider);
  if (v.providers !== undefined) {
    const p = v.providers;
    if (!Array.isArray(p) || p.length > MAX_QUEUES || p.some((x) => x !== null && !isProvider(x)))
      throw new Error(`providers lists at most ${MAX_QUEUES} queues, each null or one of ${PROVIDERS.join(', ')}.`);
    out.providers = p as (Provider | null)[];
  }
  if (v.upgrade !== undefined) {
    const u = v.upgrade as Record<string, unknown> | null;
    if (u === null) out.upgrade = null;
    else if (
      !u ||
      typeof u !== 'object' ||
      Object.keys(u).some((k) => !['provider', 'factor', 'from', 'weeks'].includes(k)) ||
      !isProvider(u.provider) ||
      !inRange(u.factor, 1.1, 20) ||
      typeof u.from !== 'string' ||
      !DAY.test(u.from) ||
      !Number.isInteger(u.weeks) ||
      !inRange(u.weeks, 1, 52)
    )
      throw new Error('upgrade is null, or a provider, a factor from 1.1 to 20, a YYYY-MM-DD from and 1 to 52 weeks.');
    else out.upgrade = { provider: u.provider, factor: u.factor as number, from: u.from, weeks: u.weeks as number };
  }
  return out;
}

export class ForecastSettingsStore {
  private readonly db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(
      'CREATE TABLE IF NOT EXISTS forecast_settings(id INTEGER PRIMARY KEY CHECK(id = 1), settings TEXT NOT NULL)',
    );
  }

  /** The saved settings; empty when nothing was saved (the forecast then uses its measured defaults). */
  get(): Partial<ForecastSettings> {
    const row = this.db.prepare('SELECT settings FROM forecast_settings WHERE id = 1').get() as
      { settings: string } | undefined;
    return row ? (JSON.parse(row.settings) as Partial<ForecastSettings>) : {};
  }

  /** Replaces the saved settings with checked ones. */
  save(input: unknown): Partial<ForecastSettings> {
    const next = parseForecastSettings(input);
    this.db
      .prepare(
        'INSERT INTO forecast_settings(id, settings) VALUES(1, ?) ON CONFLICT(id) DO UPDATE SET settings = excluded.settings',
      )
      .run(JSON.stringify(next));
    return next;
  }
}
