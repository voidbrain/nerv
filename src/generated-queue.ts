/**
 * F-164-T63: Generate queue N: a new queue filled from the order as a draft, by the rules of the one queue model
 * (src/queues.ts), and the words about it. Plain TypeScript.
 */
import { DEFAULT_JOBS_PER_REPO } from './job-rules.ts';
import { agentCanStart, isOwnersStep, type WorkGraphNode } from './live-index.ts';
import { forSession } from './step-category.ts';
import { queueName } from './queue-runs.ts';
import { agentHoursOf, awaitsVerification, BATCH_SIZE, byOrder } from './queues.ts';

/** F-164-T63: why Generate queue N took a step, or skipped one in its way. */
export type GeneratedNote =
  | { step: string; kind: 'taken'; why: 'next' | 'otherRepo' | 'docsOnly' }
  | { step: string; kind: 'skipped'; why: 'sameRepo' | 'waits'; queue: number | 'parked'; on: string };

export interface GeneratedQueue {
  /** The new queue's number. */
  queue: number;
  steps: string[];
  hours: number;
  /** The other queues' mean agent hours ahead, the hours the new one fills to; null when there is no other queue. */
  target: number | null;
  notes: GeneratedNote[];
}

/** The words generatedQueueNote reads, from the language bundle. */
export interface GeneratedQueueWords {
  wgQueueGenerated: string;
  wgQueueGeneratedFirst: string;
  wgQueueGeneratedNone: string;
  wgQueueStepsOne: string;
  wgQueueSteps: string;
}

/** F-164-T63, B-394: the note after Generate queue N, one step in the singular. */
export function generatedQueueNote(g: GeneratedQueue, t: GeneratedQueueWords): string {
  if (!g.steps.length) return t.wgQueueGeneratedNone;
  const steps = g.steps.length === 1 ? t.wgQueueStepsOne : t.wgQueueSteps.replace('{n}', String(g.steps.length));
  return (g.target === null ? t.wgQueueGeneratedFirst : t.wgQueueGenerated)
    .replace('{n}', queueName(g.queue))
    .replace('{steps}', steps)
    .replace('{hours}', String(Math.round(g.hours * 10) / 10))
    .replace('{target}', String(Math.round((g.target ?? 0) * 10) / 10));
}

/**
 * F-164-T63: a new queue filled from the order as a draft: in the committed order, the next ready agent steps not
 * queued or parked, until it holds about the other queues' mean hours ahead (or `size` steps). The queue rules
 * (F-164-T12) hold: a step whose repository as many other queues hold an open step in as may run there at once
 * (`jobsPerRepo`, F-239) is skipped, unless both are docs-only;
 * a step whose open prerequisite is in another queue, or parked, is skipped, not waited on. A locked step joins when its
 * open prerequisites are earlier in the new queue. Owner steps and steps waiting for verification stay out.
 */
export function generateQueue(
  nodes: readonly WorkGraphNode[],
  {
    queues,
    parked = [],
    size = BATCH_SIZE,
    jobsPerRepo = DEFAULT_JOBS_PER_REPO,
  }: { queues: readonly (readonly string[])[]; parked?: readonly string[]; size?: number; jobsPerRepo?: number },
): GeneratedQueue {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const isOpen = (id: string) => byId.has(id) && byId.get(id)!.state !== 'done';
  const hoursOf = (n: WorkGraphNode) => agentHoursOf(n) ?? 0;
  const queueOf = new Map<string, number>();
  queues.forEach((q, i) => q.forEach((id) => queueOf.set(id, i + 1)));
  const parkedSet = new Set(parked);
  const ahead = queues.map((q) => q.filter(isOpen).reduce((sum, id) => sum + hoursOf(byId.get(id)!), 0));
  const target = ahead.length ? ahead.reduce((a, b) => a + b, 0) / ahead.length : null;
  /** Each full repository's first open step in another queue, which a step of that repository would wait for. */
  const held = new Map<string, WorkGraphNode & { queue: number }>();
  const inRepo = new Map<string, Map<number, WorkGraphNode>>();
  for (const [id, queue] of queueOf) {
    const n = byId.get(id);
    if (!n || n.state === 'done') continue;
    const firsts = inRepo.get(n.repo) ?? new Map<number, WorkGraphNode>();
    if (!firsts.has(queue)) firsts.set(queue, n);
    inRepo.set(n.repo, firsts);
  }
  for (const [repo, firsts] of inRepo) {
    const [queue, n] = [...firsts][0]!;
    if (firsts.size >= jobsPerRepo) held.set(repo, { ...n, queue });
  }
  const steps: string[] = [];
  const notes: GeneratedNote[] = [];
  let hours = 0;
  const candidates = nodes
    .filter(
      (n) =>
        n.kind === 'step' &&
        (n.state === 'available' ? agentCanStart(n) : n.state === 'locked' && !isOwnersStep(n) && !forSession(n)) &&
        !awaitsVerification(n) &&
        !queueOf.has(n.id) &&
        !parkedSet.has(n.id),
    )
    .sort(byOrder);
  for (const n of candidates) {
    if (steps.length >= size || (target !== null && hours >= target)) break;
    const open = n.dependsOn.filter((d) => isOpen(d) && !steps.includes(d));
    const away = open.find((d) => queueOf.has(d) || parkedSet.has(d));
    if (away) {
      notes.push({ step: n.id, kind: 'skipped', why: 'waits', queue: queueOf.get(away) ?? 'parked', on: away });
      continue;
    }
    if (open.length) continue;
    const other = held.get(n.repo);
    const docs = n.category === 'docs' && other?.category === 'docs';
    if (other && !docs) {
      notes.push({ step: n.id, kind: 'skipped', why: 'sameRepo', queue: other.queue, on: other.id });
      continue;
    }
    steps.push(n.id);
    hours += hoursOf(n);
    notes.push({ step: n.id, kind: 'taken', why: docs ? 'docsOnly' : held.size ? 'otherRepo' : 'next' });
  }
  return { queue: queues.length + 1, steps, hours, target, notes };
}
