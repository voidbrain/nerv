import { riverPlan, type RiverPlanBatch, type RiverPlanStep } from './batch-river.ts';
import type { WorkGraphNode } from './live-index.ts';
import { queueName } from './queue-runs.ts';
import { BATCH_SIZE } from './queues.ts';

/**
 * F-185-T61: what a Save would start, as a band of its own beside `plan` and never in it: no time, and the other
 * queues' batches stay as they are. A queue with jobs left drafts the steps of its batch past them (`draft`); one whose
 * jobs are used up and that has no batch, its next batch by the plan's own rules. A Save would give such a queue the very
 * steps that another queue's later batch has in the plan: they stand in both, and the card in the draft names the other
 * queue (`orQueue`). Two drafts can hold one step: `draftsOffered` keeps it in one. Plain TypeScript.
 */
export function draftBands(
  nodes: readonly WorkGraphNode[],
  options: Parameters<typeof riverPlan>[1],
  plan: readonly RiverPlanBatch[],
): RiverPlanBatch[] {
  const later = new Map(plan.filter((b) => b.round > 1).flatMap((b) => b.steps.map((s) => [s.id, b.queue] as const)));
  const named = (b: RiverPlanBatch): RiverPlanBatch => ({
    ...b,
    draft: b.draft!.map((s) => {
      const orQueue = later.get(s.id);
      return orQueue === undefined || orQueue === b.queue ? s : { ...s, orQueue };
    }),
  });
  const past = plan.flatMap((b) => (b.draft?.length ? [draftBand(b, b.draft, b.number + 1, null)] : []));
  const held = new Set(options.controls?.map((c) => c.queue));
  const used = [...(options.limits ?? [])]
    .filter(([q, left]) => left === 0 && q <= options.queues && !held.has(q) && !plan.some((b) => b.queue === q))
    .map(([q]) => q);
  if (!used.length) return past.map(named);
  const now = plan.filter((b) => b.round === 1).flatMap((b) => [...b.steps, ...(b.draft ?? [])].map((s) => s.id));
  const next = riverPlan(nodes, {
    ...options,
    rounds: 1,
    limits: new Map([...options.limits!, ...used.map((q) => [q, BATCH_SIZE] as const)]),
    heldSkips: new Set([...(options.heldSkips ?? []), ...now]),
  }).flatMap((b) => {
    const draft = used.includes(b.queue) ? b.steps.filter((s) => !s.done && !s.skipped) : [];
    return draft.length ? [draftBand(b, draft, b.number, 0)] : [];
  });
  return [...past, ...next].map(named);
}

/** A step stands in the first draft that holds it only. */
function once(bands: RiverPlanBatch[]): RiverPlanBatch[] {
  const seen = new Set<string>();
  return bands.flatMap((b) => {
    const draft = (b.draft ?? []).filter((s) => !seen.has(s.id));
    draft.forEach((s) => seen.add(s.id));
    return draft.length ? [{ ...b, draft }] : [];
  });
}

/**
 * The drafts whose queue has a Save line to press: a draft asks for a Save, so none is drawn without one. Only then does a
 * step of two drafts stay in the first alone: one taken out for a draft that is not drawn would be in none.
 */
export const draftsOffered = (
  bands: readonly RiverPlanBatch[],
  lines: readonly { save: readonly { queue: number }[] }[],
): RiverPlanBatch[] => once(bands.filter((b) => lines.some((l) => l.save.some((s) => s.queue === b.queue))));

const draftBand = (
  b: RiverPlanBatch,
  draft: RiverPlanStep[],
  number: number,
  stopsAfter: number | null,
): RiverPlanBatch => ({
  ...b,
  id: `q${b.queue}-draft`,
  number,
  zone: 'queued',
  status: 'waiting',
  steps: [],
  draft,
  done: 0,
  hoursLeft: 0,
  start: null,
  since: null,
  dependsOn: [],
  needs: [],
  stopsAfter,
});

/** The line of a draft's band: what it is, and that its queue's jobs are used up when they are. */
export const draftNote = (b: RiverPlanBatch, t: { rvDraft: string }, used: string): string[] => [
  t.rvDraft,
  ...(b.stopsAfter === 0 ? [used] : []),
];

/** A band's steps and hours; a draft's own band counts its draft. */
export function bandCounts(b: RiverPlanBatch): { total: number; hoursLeft: number } {
  if (b.steps.length || !b.draft?.length) return { total: b.steps.length, hoursLeft: b.hoursLeft };
  return { total: b.draft.length, hoursLeft: b.draft.reduce((sum, s) => sum + (s.hours ?? 0), 0) };
}

type StateWord =
  | 'rvDraft'
  | 'rvDraftOr'
  | 'rvBandDone'
  | 'rvBandSkipped'
  | 'rvCardNow'
  | 'rvBandTodo'
  | 'rvForSession'
  | 'rvBandWaitsOnOwner';

/** What a step's card says of its state: a draft and who else may take it, done, skipped and why, running now or to do, and that it waits on you. */
export function stateWords(
  s: RiverPlanStep,
  t: Record<StateWord, string>,
  { draft, now }: { draft: boolean; now: boolean },
): string[] {
  if (draft)
    return [t.rvDraft, ...(s.orQueue === undefined ? [] : [t.rvDraftOr.replace('{queue}', queueName(s.orQueue))])];
  if (s.done) return [t.rvBandDone];
  if (s.skipped) return [t.rvBandSkipped + (s.reason ? `: ${s.reason}` : '')];
  // F-185-T69: a step only a session does never waits for a queue to start it.
  return [
    now ? t.rvCardNow : s.session ? t.rvForSession : t.rvBandTodo,
    ...(!s.owner && s.waitsOnOwner ? [t.rvBandWaitsOnOwner] : []),
  ];
}
