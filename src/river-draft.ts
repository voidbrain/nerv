import { riverPlan, type RiverPlanBatch, type RiverPlanStep } from './batch-river.ts';
import type { WorkGraphNode } from './live-index.ts';
import { BATCH_SIZE } from './queues.ts';

/**
 * F-185-T61: what a Save would start in each queue whose jobs are used up and that has no batch in `plan`: its next
 * batch by the plan's own rules, as a draft. Beside the plan, never in it: no time, no hours, and the other queues'
 * batches stay as they are. Plain TypeScript.
 */
export function draftBands(
  nodes: readonly WorkGraphNode[],
  options: Parameters<typeof riverPlan>[1],
  plan: readonly RiverPlanBatch[],
): RiverPlanBatch[] {
  const held = new Set(options.controls?.map((c) => c.queue));
  const used = [...(options.limits ?? [])]
    .filter(([q, left]) => left === 0 && q <= options.queues && !held.has(q) && !plan.some((b) => b.queue === q))
    .map(([q]) => q);
  if (!used.length) return [];
  const now = plan.filter((b) => b.round === 1).flatMap((b) => [...b.steps, ...(b.draft ?? [])].map((s) => s.id));
  return riverPlan(nodes, {
    ...options,
    rounds: 1,
    limits: new Map([...options.limits!, ...used.map((q) => [q, BATCH_SIZE] as const)]),
    heldSkips: new Set([...(options.heldSkips ?? []), ...now]),
  }).flatMap((b) => {
    const draft = used.includes(b.queue) ? b.steps.filter((s) => !s.done && !s.skipped) : [];
    return draft.length
      ? [
          {
            ...b,
            id: `q${b.queue}-draft`,
            zone: 'queued' as const,
            status: 'waiting' as const,
            steps: [],
            draft,
            done: 0,
            hoursLeft: 0,
            start: null,
            since: null,
            stopsAfter: 0,
          },
        ]
      : [];
  });
}

/** A band's steps and hours: its own, or those of the draft when it holds nothing else. */
export function bandCounts(b: RiverPlanBatch): { total: number; hoursLeft: number } {
  if (b.steps.length || !b.draft?.length) return { total: b.steps.length, hoursLeft: b.hoursLeft };
  return { total: b.draft.length, hoursLeft: b.draft.reduce((sum, s) => sum + (s.hours ?? 0), 0) };
}

type StateWord = 'rvDraft' | 'rvBandDone' | 'rvBandSkipped' | 'rvCardNow' | 'rvBandTodo' | 'rvBandWaitsOnOwner';

/** What a step's card says of its state: a draft, done, skipped and why, running now or to do, and that it waits on you. */
export function stateWords(
  s: RiverPlanStep,
  t: Record<StateWord, string>,
  { draft, now }: { draft: boolean; now: boolean },
): string[] {
  if (draft) return [t.rvDraft];
  if (s.done) return [t.rvBandDone];
  if (s.skipped) return [t.rvBandSkipped + (s.reason ? `: ${s.reason}` : '')];
  return [now ? t.rvCardNow : t.rvBandTodo, ...(!s.owner && s.waitsOnOwner ? [t.rvBandWaitsOnOwner] : [])];
}
