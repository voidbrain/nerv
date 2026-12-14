/**
 * F-181-T10: one group of steps for the one group panel (🧱 Bricks bx-group-panel): a river batch, an owner session
 * or a night run, with its kind, start and length and its steps in order. The river and the calendar both open it.
 * Plain TypeScript, no I/O.
 */
import type { RiverPlanBatch } from './batch-river.ts';
import { SESSION_HOUR, stepHours, type ForecastNight, type ForecastSession } from './forecast.ts';
import type { WorkGraphNode } from './live-index.ts';
import { repoMark, type RepoName } from './workshop-cards.ts';

export interface GroupStep {
  id: string;
  title: string;
  /** Hours left; null when unknown. */
  hours: number | null;
  done: boolean;
  /** The step its queue starts next (batches only). */
  next?: boolean;
  /** Merged or 0 h left: it waits for verification (batches only). */
  verify?: boolean;
  /** Its prerequisites are not done (batches only). */
  waiting?: boolean;
}

export type StepGroup =
  | {
      kind: 'batch';
      id: string;
      queue: number;
      round: number;
      /** The forecast start (ms), or null. */
      start: number | null;
      /** B-330: a running store batch's frozen time (ms), or null. */
      since: number | null;
      done: number;
      hoursLeft: number;
      steps: GroupStep[];
    }
  | { kind: 'session'; id: string; day: string; start: number; minutes: number; kept: boolean; steps: GroupStep[] }
  | {
      kind: 'night';
      id: string;
      day: string;
      /** F-170-T15: its night queue, the hours the night runs, and the steps still in the draft. */
      queue: number;
      model: string;
      start: number;
      hours: number;
      of: number;
      drafts: string[];
      steps: GroupStep[];
    };

export function batchGroup(b: RiverPlanBatch): StepGroup {
  return {
    kind: 'batch',
    id: b.id,
    queue: b.queue,
    round: b.round,
    start: b.start,
    since: b.since,
    done: b.done,
    hoursLeft: b.hoursLeft,
    steps: b.steps.map((s) => ({
      id: s.id,
      title: s.title,
      hours: s.hours,
      done: s.done,
      next: s.next,
      verify: s.verify,
      waiting: s.waiting,
    })),
  };
}

/** The steps named by `ids`, from the graph; an ID the graph no longer has keeps its ID as its title. */
function stepsOf(ids: readonly string[], nodes: readonly WorkGraphNode[]): GroupStep[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  return ids.map((id) => {
    const n = byId.get(id);
    return n
      ? { id, title: n.title, hours: stepHours(n), done: n.state === 'done' }
      : { id, title: id, hours: null, done: false };
  });
}

function atTime(day: string, hour: number, minute = 0): number {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(y!, m! - 1, d!, hour, minute).getTime();
}

/** An owner session, at its kept time (F-170-T30) or the evening's; its id is the calendar's. */
export function sessionGroup(
  s: ForecastSession,
  nodes: readonly WorkGraphNode[],
): Extract<StepGroup, { kind: 'session' }> {
  const [h, m] = s.time ? s.time.split(':').map(Number) : [SESSION_HOUR, 0];
  return {
    kind: 'session',
    id: 'session-' + s.day + (s.time ? 'T' + s.time : ''),
    day: s.day,
    start: atTime(s.day, h!, m!),
    minutes: s.minutes,
    kept: s.confirmed,
    steps: stepsOf(s.items, nodes),
  };
}

/** F-170-T15: a night queue's night, the calendar's id for it. */
export const nightId = (n: Pick<ForecastNight, 'queue' | 'day'>) => `night-${n.queue}-${n.day}`;

/** A night run, from its night queue's start time; its id is the calendar's. */
export function nightGroup(n: ForecastNight, nodes: readonly WorkGraphNode[]): Extract<StepGroup, { kind: 'night' }> {
  const [h, m] = n.from.split(':').map(Number);
  return {
    kind: 'night',
    id: nightId(n),
    day: n.day,
    queue: n.queue,
    model: n.model,
    start: atTime(n.day, h!, m!),
    hours: n.hours,
    of: n.of,
    drafts: n.drafts,
    steps: stepsOf(n.items, nodes),
  };
}

/**
 * F-181-T38 (the approved mock's Planned panel, "1 of 3 h", "3 h free"): the hours a slot holds out of its length: a
 * night's work out of its night queue's hours, a session's steps out of its minutes.
 */
export function slotFill(g: Extract<StepGroup, { kind: 'session' | 'night' }>): { filled: number; of: number } {
  if (g.kind === 'night') return { filled: g.hours, of: g.of };
  const filled = g.steps.reduce((sum, s) => sum + (s.hours ?? 0), 0);
  return { filled: Math.round(filled * 100) / 100, of: g.minutes / 60 };
}

/** F-170-T16: a step's card in a session or night (🧱 Bricks CalendarItem): project icon, title, hours, one line. */
export interface GroupItem {
  id: string;
  icon?: string;
  title: string;
  duration?: string;
  description?: string;
}

/**
 * F-170-T16: the steps named by `ids` as cards. The graph carries no goal text, so the one line is the step's
 * reference and its area; an ID the graph no longer has keeps its ID as its title.
 */
export function groupItems(
  ids: readonly string[],
  nodes: readonly WorkGraphNode[],
  repos: readonly RepoName[],
): GroupItem[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  return ids.map((id) => {
    const n = byId.get(id);
    if (!n) return { id, title: id };
    const { mark, name } = repoMark(repos, n.repo);
    const hours = stepHours(n);
    return {
      id,
      icon: mark,
      title: n.title,
      ...(hours === null ? {} : { duration: `${hours} h` }),
      description: `${name}:${n.stepId} · ${n.area}`,
    };
  });
}
