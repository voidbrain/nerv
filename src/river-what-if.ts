/**
 * F-181-T21 (river v2, docs/design/river-v2.md, second pass, row 14): what a what-if moves in the river, from comparing
 * the plan's forecast with the what-if's: a batch that starts earlier or later than the plan batches that held its
 * steps (a batch id holds other steps once a queue is added), a batch only the what-if has, a step in
 * no batch ready at another time and a milestone on another day. Plain TypeScript, no I/O.
 */
import { isoDay } from './forecast.ts';

/**
 * One side of the comparison: the river's batches with the start their band shows and their steps, its pool steps with
 * their forecast end, its milestones.
 */
export interface WhatIfSide {
  batches: readonly { id: string; start: number | null; steps: readonly string[] }[];
  steps: readonly { id: string; end: number }[];
  /** B-505-T03: null while its day is not known. */
  milestones: readonly { id: string; at: number | null }[];
}

export type WhatIfMove =
  | { kind: 'added'; id: string }
  /** `by` ms later, earlier when negative. */
  | { kind: 'batch'; id: string; by: number }
  | { kind: 'step' | 'milestone'; id: string; at: number; was: number };

/** A forecast's slots: the owner's sessions and the nights, each with its day and steps. */
interface Slots {
  sessions: readonly { day: string; items: readonly string[] }[];
  nights: readonly { day: string; items: readonly string[] }[];
}

/**
 * The steps the what-if puts in a session or a night on another day than the plan, each with the day it had, null when
 * it had none: the plan column's change labels.
 */
export function slotMoves(plan: Slots, whatIf: Slots): Map<string, string | null> {
  const days = (f: Slots) => [...f.sessions, ...f.nights].flatMap((s) => s.items.map((id) => [id, s.day] as const));
  const was = new Map(days(plan));
  return new Map(
    days(whatIf).flatMap(([id, day]) => (was.get(id) === day ? [] : [[id, was.get(id) ?? null] as const])),
  );
}

/** Moves under half an hour are forecast noise, not something the owner acts on. */
const MIN_MOVE_MS = 30 * 60_000;

/** The what-if's moves against the plan, in the what-if's order: batches (moved or added), then steps, then milestones. */
export function whatIfMoves(plan: WhatIfSide, whatIf: WhatIfSide): WhatIfMove[] {
  const ids = new Set(plan.batches.map((b) => b.id));
  const held = new Map(plan.batches.flatMap((b) => b.steps.map((s) => [s, b.start] as const)));
  const ends = new Map(plan.steps.map((s) => [s.id, s.end]));
  const days = new Map(plan.milestones.map((m) => [m.id, m.at]));
  const moves: WhatIfMove[] = [];
  for (const b of whatIf.batches) {
    if (!ids.has(b.id)) moves.push({ kind: 'added', id: b.id });
    else {
      const was = b.steps.flatMap((s) => {
        const at = held.get(s);
        return at === undefined || at === null ? [] : [at];
      });
      if (was.length && b.start !== null && Math.abs(b.start - Math.min(...was)) >= MIN_MOVE_MS)
        moves.push({ kind: 'batch', id: b.id, by: b.start - Math.min(...was) });
    }
  }
  for (const s of whatIf.steps) {
    const was = ends.get(s.id);
    if (was !== undefined && Math.abs(s.end - was) >= MIN_MOVE_MS)
      moves.push({ kind: 'step', id: s.id, at: s.end, was });
  }
  for (const m of whatIf.milestones) {
    const was = days.get(m.id);
    if (typeof was === 'number' && m.at !== null && isoDay(m.at) !== isoDay(was))
      moves.push({ kind: 'milestone', id: m.id, at: m.at, was });
  }
  return moves;
}
