/**
 * F-170-T04 (docs/decisions/forecast.md, "Baseline"; owner decision 3, 2026-12-07): a baseline is a saved copy of the
 * forecast (each open step's landing day and hours, and whether the goal holds it), taken by hand or on each committed
 * reorder, kept in NERV's SQLite (operational state, not git), newest first, one automatic baseline a day. Plan versus
 * actual compares a baseline with the landings (the day a step closed, else implemented) and actual hours, per step,
 * per repository and per goal. Plain TypeScript, no framework.
 */
import type { DatabaseSync } from 'node:sqlite';
import { isoDay, landsAt, stepHours, type Forecast } from './forecast.ts';
import type { WorkGraphGoal, WorkGraphNode } from './live-index.ts';

export const BASELINE_REASONS = ['manual', 'reorder'] as const;
export type BaselineReason = (typeof BASELINE_REASONS)[number];

export interface BaselineItem {
  id: string;
  repo: string;
  /** The planned landing day (YYYY-MM-DD). */
  end: string;
  hours: number | null;
  /** The goal's target when the goal held the step, else null. */
  goal: string | null;
}

export interface BaselineSummary {
  id: number;
  saved: string;
  reason: BaselineReason;
  count: number;
}

export interface Baseline extends BaselineSummary {
  items: BaselineItem[];
}

const MAX_ITEMS = 3000;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const ITEM_KEYS = new Set(['id', 'repo', 'end', 'hours', 'goal']);
const text = (v: unknown, max: number) => typeof v === 'string' && v.length > 0 && v.length <= max;

/** A baseline to save, checked: its reason and up to 3000 items. */
export function parseBaseline(value: unknown): { reason: BaselineReason; items: BaselineItem[] } {
  const v = value as Record<string, unknown> | null;
  if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).some((k) => k !== 'reason' && k !== 'items'))
    throw new Error('A baseline takes reason and items.');
  if (!BASELINE_REASONS.includes(v.reason as BaselineReason)) throw new Error('reason is manual or reorder.');
  if (!Array.isArray(v.items) || v.items.length > MAX_ITEMS)
    throw new Error(`items is a list of at most ${MAX_ITEMS} steps.`);
  const items = v.items.map((raw): BaselineItem => {
    const i = raw as Record<string, unknown> | null;
    if (!i || typeof i !== 'object' || Object.keys(i).some((k) => !ITEM_KEYS.has(k)))
      throw new Error('A baseline item takes id, repo, end, hours and goal.');
    if (!text(i.id, 200) || !text(i.repo, 100)) throw new Error('A baseline item names its step and repository.');
    if (typeof i.end !== 'string' || !DAY.test(i.end)) throw new Error('end is a YYYY-MM-DD day.');
    if (i.hours !== null && (typeof i.hours !== 'number' || !Number.isFinite(i.hours) || i.hours < 0))
      throw new Error('hours is a number of at least 0, or null.');
    if (i.goal !== null && !text(i.goal, 200)) throw new Error('goal names the goal, or is null.');
    return { id: i.id as string, repo: i.repo as string, end: i.end, hours: i.hours, goal: i.goal as string | null };
  });
  return { reason: v.reason as BaselineReason, items };
}

export class BaselineStore {
  private readonly db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(
      'CREATE TABLE IF NOT EXISTS forecast_baselines(id INTEGER PRIMARY KEY AUTOINCREMENT, saved TEXT NOT NULL, ' +
        'reason TEXT NOT NULL, items TEXT NOT NULL)',
    );
  }

  /** Every baseline, newest first, without its items. */
  list(): BaselineSummary[] {
    return (
      this.db
        .prepare('SELECT id, saved, reason, json_array_length(items) AS count FROM forecast_baselines ORDER BY id DESC')
        .all() as unknown as BaselineSummary[]
    ).map((b) => ({ ...b }));
  }

  get(id: number): Baseline | null {
    const row = this.db.prepare('SELECT id, saved, reason, items FROM forecast_baselines WHERE id = ?').get(id) as
      { id: number; saved: string; reason: BaselineReason; items: string } | undefined;
    if (!row) return null;
    const items = JSON.parse(row.items) as BaselineItem[];
    return { id: row.id, saved: row.saved, reason: row.reason, count: items.length, items };
  }

  /** Saves a baseline; an automatic one (reorder) replaces the automatic one of the same day. */
  save(input: unknown, now = new Date()): BaselineSummary {
    const { reason, items } = parseBaseline(input);
    const saved = now.toISOString();
    if (reason === 'reorder')
      this.db
        .prepare("DELETE FROM forecast_baselines WHERE reason = 'reorder' AND substr(saved, 1, 10) = ?")
        .run(saved.slice(0, 10));
    const r = this.db
      .prepare('INSERT INTO forecast_baselines(saved, reason, items) VALUES(?, ?, ?)')
      .run(saved, reason, JSON.stringify(items));
    return { id: Number(r.lastInsertRowid), saved, reason, count: items.length };
  }
}

/** The forecast as a baseline: each open step's landing day and hours, and the goal's target when it holds the step. */
export function baselineItems(
  f: Forecast,
  nodes: readonly WorkGraphNode[],
  goal: Pick<WorkGraphGoal, 'target' | 'openSteps'> | null,
): BaselineItem[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const inGoal = new Set(goal?.openSteps ?? []);
  return f.items.map((i) => {
    const n = byId.get(i.id);
    return {
      id: i.id,
      repo: n?.repo ?? i.id.split(':')[0]!,
      end: isoDay(landsAt(i)),
      hours: n ? stepHours(n) : null,
      goal: inGoal.has(i.id) ? goal!.target : null,
    };
  });
}

export interface StepDrift {
  id: string;
  planned: string;
  actual: string | null;
  /** Days late (negative: early); null while the step has not landed. */
  driftDays: number | null;
  plannedHours: number | null;
  actualHours: number | null;
}

export interface GroupDrift {
  key: string;
  steps: number;
  landed: number;
  late: number;
  plannedHours: number;
  actualHours: number;
  /** The most days late among the landed steps; null with none landed. */
  worstDays: number | null;
}

export interface PlanVersusActual {
  steps: StepDrift[];
  byRepo: GroupDrift[];
  /** By the goal's target; the steps outside the goal under the empty key. */
  byGoal: GroupDrift[];
}

const dayNumber = (day: string) => Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10)) / 86_400_000;

export function planVersusActual(baseline: Baseline, nodes: readonly WorkGraphNode[]): PlanVersusActual {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const steps = baseline.items.map((i): StepDrift => {
    const n = byId.get(i.id);
    const landed = n ? (n.closedOn ?? n.implementedOn) : null;
    const actual = landed ? landed.slice(0, 10) : null;
    return {
      id: i.id,
      planned: i.end,
      actual,
      driftDays: actual ? dayNumber(actual) - dayNumber(i.end) : null,
      plannedHours: i.hours,
      actualHours: actual ? (n?.actualHours ?? null) : null,
    };
  });
  const group = (keyOf: (i: BaselineItem) => string): GroupDrift[] => {
    const out = new Map<string, GroupDrift>();
    baseline.items.forEach((i, k) => {
      const s = steps[k]!;
      const key = keyOf(i);
      const g = out.get(key) ?? { key, steps: 0, landed: 0, late: 0, plannedHours: 0, actualHours: 0, worstDays: null };
      g.steps++;
      g.plannedHours += i.hours ?? 0;
      if (s.driftDays !== null) {
        g.landed++;
        if (s.driftDays > 0) g.late++;
        g.actualHours += s.actualHours ?? 0;
        g.worstDays = Math.max(g.worstDays ?? -Infinity, s.driftDays);
      }
      out.set(key, g);
    });
    return [...out.values()];
  };
  return { steps, byRepo: group((i) => i.repo), byGoal: group((i) => i.goal ?? '') };
}
