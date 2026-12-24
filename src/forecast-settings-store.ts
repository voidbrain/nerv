/**
 * F-170-T10: the forecast settings the owner saves (queues, hours a day, the kept sessions; F-186-T02:
 * days off, holidays and emptied evenings) in NERV's
 * SQLite, so the Mac, the phone and the service read one calendar. Operational state, not git. Plain TypeScript.
 */
import type { DatabaseSync } from 'node:sqlite';
import type { ForecastSettings } from './forecast.ts';
import { bindRuns, parseQueueRuns } from './queue-runs.ts';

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
]);
const inRange = (v: unknown, lo: number, hi: number) =>
  typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi;

/** Saved forecast settings, checked: each key optional, every value in its range. */
export function parseForecastSettings(value: unknown, keptModels: readonly string[] = []): Partial<ForecastSettings> {
  const v = value as Record<string, unknown> | null;
  if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).some((k) => !KEYS.has(k)))
    throw new Error(
      'Forecast settings take queues, hoursPerDay, confirmed, times, off, weeklyOff, holidays, emptied and runs.',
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
  // F-170-T15: the night queue moved to NERV's queue state (src/queue-store.ts): an older page's `night` is dropped.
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
  if (v.runs !== undefined) out.runs = parseQueueRuns(v.runs, keptModels);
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
    if (!row) return {};
    // F-170-T15: settings saved before night queues keep everything but their night.
    const { night: _, ...saved } = JSON.parse(row.settings) as Partial<ForecastSettings> & { night?: unknown };
    // B-479: runs saved before they named their queue take it here, under the count they were saved with.
    if (saved.runs && saved.queues !== undefined) saved.runs = bindRuns(saved.runs, saved.queues);
    return saved;
  }

  /** F-268-T03: replaces every setting but the queues and their runs, which only Store.saveQueueSetting changes. */
  saveOthers(input: unknown): Partial<ForecastSettings> {
    const {
      queues: _queues,
      runs: _runs,
      ...others
    } = parseForecastSettings(
      input,
      (this.get().runs ?? []).map((r) => r.model),
    );
    const { queues, runs } = this.get();
    return this.save({ ...others, ...(queues !== undefined ? { queues } : {}), ...(runs ? { runs } : {}) });
  }

  /** Replaces the saved settings with checked ones. */
  save(input: unknown): Partial<ForecastSettings> {
    const before = this.get().runs ?? [];
    const next = parseForecastSettings(
      input,
      before.map((r) => r.model),
    );
    if (next.runs && next.queues !== undefined) next.runs = bindRuns(next.runs, next.queues, before);
    this.db
      .prepare(
        'INSERT INTO forecast_settings(id, settings) VALUES(1, ?) ON CONFLICT(id) DO UPDATE SET settings = excluded.settings',
      )
      .run(JSON.stringify(next));
    return next;
  }
}
