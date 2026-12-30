/**
 * F-256-T17: what comes next and why, by plain code: first what repairs something broken, then what is half done, then
 * new work, and beside it what stands still. The order of the areas is the owner's: it is followed, never changed; only
 * inside an area do small steps go first when little of the subscriptions is left. Codes, no words: the page says them
 * (web/src/planner-words.ts). Plain TypeScript.
 */
import type { DatabaseSync } from 'node:sqlite';
import type { KeeperFinding } from './keeper.ts';
import type { OutcomeRow, Repair } from './keeper-repair.ts';
import { agentCanStart, inProgress, isOwnersStep, type WorkGraphNode } from './live-index.ts';
import { nearlyUsed } from './provider-allowance.ts';
import type { Unowned } from './solution-look.ts';
import type { UsageProvider } from './usage-allowance.ts';
import { holdingWindow } from './window-hold.ts';

export type NextWhy = 'repair' | 'bug' | 'begun' | 'record' | 'new';
export type LookWhy =
  'stopped' | 'wait-over' | 'waits-for-owner' | 'waits-for-nobody' | 'still' | 'approval' | 'repository';

export interface PlanLine<Why> {
  /** The step (repo:ID), when it is one of the live index. */
  step: string | null;
  project: string | null;
  title: string;
  hours: number | null;
  why: Why;
  /** record: steps done; waits-…: steps that wait for it. */
  n?: number;
  /** record: all its steps. */
  of?: number;
  area?: string;
  since?: string;
}
/** The room on a subscription: the share left of the window that holds its queues; null when it was not measured. */
export interface Room {
  provider: string;
  left: number | null;
  full: boolean;
  until: string | null;
}
export interface Plan {
  at: string;
  room: Room[];
  next: PlanLine<NextWhy>[];
  look: PlanLine<LookWhy>[];
  /** What each list leaves out: only the first of each reason are named. */
  more: Partial<Record<NextWhy | LookWhy, number>>;
}
export interface PlanFacts {
  nodes: readonly WorkGraphNode[];
  /** Steps a job, a queue or a lane has. */
  taken: ReadonlySet<string>;
  /** When a job last worked on a step. */
  worked: ReadonlyMap<string, string>;
  findings: readonly KeeperFinding[];
  outcomes: readonly OutcomeRow[];
  repairs: readonly Repair[];
  unowned: readonly Unowned[];
  usage: readonly UsageProvider[];
}

/** A half-done step nobody touched for this long stands still. */
const STILL_MS = 7 * 86_400_000;
/** At most this many of each reason are named. */
const EACH = 4;
/** With less than this left on every measured subscription, small steps go first inside an area. */
const LITTLE_LEFT = 25;
const SMALL_HOURS = 2;

const finished = (n: WorkGraphNode) => n.state === 'done' || ['implemented', 'verified', 'closed'].includes(n.status);

export function roomOf(usage: readonly UsageProvider[], now: Date): Room[] {
  return usage.map((p) => {
    const w = holdingWindow(p.windows);
    const known = w && !w.stale && !(w.resetsAt && Date.parse(w.resetsAt) <= now.getTime());
    return {
      provider: p.provider,
      left: known ? Math.max(0, 100 - Math.round(w.usedPercent)) : null,
      full: !!p.limitHit || nearlyUsed(p.provider, usage, now.getTime()) !== null,
      until: known ? w.resetsAt : null,
    };
  });
}

export function planNext(f: PlanFacts, now: Date): Plan {
  const steps = f.nodes.filter((n) => n.kind === 'step');
  const byId = new Map(steps.map((n) => [n.id, n]));
  const room = roomOf(f.usage, now);
  const measured = room.filter((r) => r.left !== null || r.full);
  const little = measured.length > 0 && measured.every((r) => r.full || r.left! < LITTLE_LEFT);
  const big = (n: WorkGraphNode) => (little && (n.agentHours ?? n.remainingHours ?? 0) > SMALL_HOURS ? 1 : 0);
  const rank = (v: number | null) => v ?? Number.MAX_SAFE_INTEGER;
  const byPlace = (a: WorkGraphNode, b: WorkGraphNode) =>
    Number(b.pinned) - Number(a.pinned) ||
    rank(a.areaRank) - rank(b.areaRank) ||
    big(a) - big(b) ||
    rank(a.placement) - rank(b.placement);

  const records = new Map<string, { done: number; all: number }>();
  for (const n of steps) {
    const r = records.get(`${n.repo}:${n.parent}`) ?? { done: 0, all: 0 };
    records.set(`${n.repo}:${n.parent}`, { done: r.done + Number(finished(n)), all: r.all + 1 });
  }
  const busy = (n: WorkGraphNode) => f.taken.has(n.id) || inProgress(n, f.taken, now);
  const line = <W>(n: WorkGraphNode, why: W, more: Partial<PlanLine<W>> = {}): PlanLine<W> => ({
    step: n.id,
    project: n.repo,
    title: n.title,
    hours: n.remainingHours,
    why,
    ...more,
  });

  const next: PlanLine<NextWhy>[] = f.repairs
    .filter((r) => r.state === 'open')
    .flatMap((r) => {
      const about = f.outcomes.find((o) => o.repair === r.n && !o.cleared);
      return about
        ? [{ step: null, project: r.repo, title: about.what, hours: null, why: 'repair' as const, since: about.at }]
        : [];
    });
  const free = steps.filter((n) => !finished(n) && agentCanStart(n) && !busy(n)).sort(byPlace);
  const why = (n: WorkGraphNode): PlanLine<NextWhy> => {
    if (n.stepId.startsWith('B-')) return line(n, 'bug');
    const since = f.worked.get(n.id) ?? n.claim?.since;
    if (since) return line(n, 'begun', { since });
    const r = records.get(`${n.repo}:${n.parent}`)!;
    return r.done ? line(n, 'record', { n: r.done, of: r.all }) : line(n, 'new', { area: n.area });
  };
  next.push(...free.map(why));

  const look: PlanLine<LookWhy>[] = f.outcomes
    .filter((o) => o.outcome === 'stopped' && !o.cleared)
    .map((o) => ({ step: null, project: o.project, title: o.what, hours: null, why: 'stopped', since: o.at }));
  for (const x of f.findings) {
    if (x.kind === 'waits-on-done') {
      const id = x.subject.includes(':') ? x.subject : `${x.project}:${x.subject}`;
      const n = byId.get(id);
      look.push(
        n
          ? line(n, 'wait-over', { since: x.since })
          : { step: null, project: x.project, title: x.what, hours: null, why: 'wait-over', since: x.since },
      );
    }
    if (x.kind === 'approvals-open')
      look.push({ step: null, project: x.project, title: x.what, hours: null, why: 'approval', since: x.since });
  }
  for (const n of steps.filter((s) => !finished(s)).sort(byPlace)) {
    // Its last known sign of life; without one nothing is claimed.
    const since = [f.worked.get(n.id), n.claim?.since]
      .filter((t) => t)
      .sort()
      .at(-1);
    if (since && !f.taken.has(n.id) && now.getTime() - Date.parse(since) >= STILL_MS)
      look.push(line(n, 'still', { since }));
  }
  look.push(...holders(steps, byId, busy));
  for (const u of f.unowned)
    if (u.kind === 'repository')
      look.push({ step: null, project: null, title: u.name, hours: null, why: 'repository', since: u.since });

  const more: Plan['more'] = {};
  const first = <W extends NextWhy | LookWhy>(lines: PlanLine<W>[], order: readonly W[]) =>
    order.flatMap((w) => {
      const of = lines.filter((l) => l.why === w);
      if (of.length > EACH) more[w] = of.length - EACH;
      return of.slice(0, EACH);
    });
  return {
    at: now.toISOString(),
    room,
    next: first(next, ['repair', 'bug', 'begun', 'record', 'new']),
    look: first(look, [
      'stopped',
      'wait-over',
      'still',
      'waits-for-owner',
      'waits-for-nobody',
      'approval',
      'repository',
    ]),
    more,
  };
}

/** What others wait for while nobody works on it: the first unfinished step of each chain, the one that holds most first. */
function holders(
  steps: readonly WorkGraphNode[],
  byId: ReadonlyMap<string, WorkGraphNode>,
  busy: (n: WorkGraphNode) => boolean,
): PlanLine<LookWhy>[] {
  const open = (n: WorkGraphNode) =>
    n.dependsOn.flatMap((id) => {
      const d = byId.get(id);
      return d && !finished(d) ? [d] : [];
    });
  const waits = new Map<string, number>();
  for (const n of steps) {
    if (finished(n)) continue;
    const seen = new Set([n.id]);
    const todo = open(n);
    while (todo.length) {
      const d = todo.pop()!;
      if (seen.has(d.id)) continue;
      seen.add(d.id);
      const before = open(d);
      if (before.length) todo.push(...before);
      else if (!busy(d)) waits.set(d.id, (waits.get(d.id) ?? 0) + 1);
    }
  }
  return [...waits]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([id, n]) => {
      const d = byId.get(id)!;
      const why = isOwnersStep(d) ? 'waits-for-owner' : 'waits-for-nobody';
      return { step: id, project: d.repo, title: d.title, hours: d.remainingHours, why, n };
    });
}

/** The newest plan and when it was made: the proof that the planner did its round. */
export class PlanStore {
  private readonly db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(
      'CREATE TABLE IF NOT EXISTS plans(one INTEGER PRIMARY KEY CHECK(one=1),at TEXT NOT NULL,plan TEXT NOT NULL)',
    );
  }
  keep(plan: Plan): void {
    this.db.prepare('INSERT OR REPLACE INTO plans VALUES(1,?,?)').run(plan.at, JSON.stringify(plan));
  }
  last(): Plan | null {
    const row = this.db.prepare('SELECT plan FROM plans').get() as { plan: string } | undefined;
    return row ? (JSON.parse(row.plan) as Plan) : null;
  }
}
