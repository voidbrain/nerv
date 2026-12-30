/**
 * F-170-T15: the forecast's night queues: which night each step of a confirmed batch, then each draft, runs in, one
 * after the other. Plain TypeScript, no I/O.
 */
import { nightAfter, nightAt, packNights, type NightPlan } from './night-queue.ts';
import type { AllowanceBook } from './provider-allowance.ts';

/** An agent step's hours left; `missing`: it has no estimate, so they are too few. */
export interface NightStep {
  hours: number | null;
  missing: boolean;
  /** The working time to expect of it (F-258-T10). */
  work: number;
}
export interface NightSlot {
  start: number;
  end: number;
  queue: -1;
  atLeast: boolean;
  /** The night queue and the night (its start) the step runs in. */
  night: { queue: number; at: number; draft: boolean };
}

/**
 * First each night queue's confirmed batch, from the night running now, then its drafts, from the next night not started,
 * each in the first night with room for its hours (as Confirm batch packs them). The hours count in `book`.
 */
export function placeNights(
  plans: readonly NightPlan[],
  steps: ReadonlyMap<string, NightStep>,
  book: AllowanceBook,
  now: number,
): Map<string, NightSlot> {
  const out = new Map<string, NightSlot>();
  for (const plan of plans) {
    const used = new Map<number, number>();
    // B-636: from this night on, a missing estimate can move what the queue runs.
    let doubt = Infinity;
    const place = (ids: readonly string[], first: number, draft: boolean) => {
      for (const id of ids) {
        const step = steps.get(id);
        if (!step || out.has(id)) continue;
        const { work } = step;
        // F-170-T25 (owner 2026-12-14, "delay nights too"): a step whose week has no allowance left goes to the first
        // night after its provider's reset.
        for (let from = first; ;) {
          const probe = new Map(used);
          const { start, night } = packNights([{ id, hours: step.hours }], plan, from, probe)[0]!;
          const ok = book.start(plan.queue, start, work);
          if (ok > start) {
            from = nightAfter(plan, ok);
            continue;
          }
          probe.forEach((h, at) => used.set(at, h));
          const moves = night >= doubt || book.doubted(plan.queue, start);
          const atLeast = moves || step.missing;
          book.book(plan.queue, start, work);
          if (atLeast) {
            // One whose own place is in doubt may even run on an earlier night than said.
            doubt = moves ? -Infinity : Math.min(doubt, night);
            book.doubt(plan.queue, moves ? now : start);
          }
          const end = start + work * 3_600_000;
          out.set(id, { start, end, queue: -1, atLeast, night: { queue: plan.queue, at: night, draft } });
          break;
        }
      }
    };
    // A batch confirmed while a night ran is for the next one (Confirm packs from the next night not started).
    const frozen = Date.parse(plan.batch?.frozen ?? '');
    place(
      plan.batch?.steps ?? [],
      Math.max(nightAt(plan, now), Number.isFinite(frozen) ? nightAfter(plan, frozen) : 0),
      false,
    );
    place(plan.drafts, nightAfter(plan, now), true);
  }
  return out;
}
