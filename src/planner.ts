/**
 * F-256-T17: what comes next and why, by plain code: first what repairs something broken, then what is half done, then
 * new work, and beside it what stands still. The order of the areas is the owner's: it is followed, never changed; only
 * inside an area do small steps go first when little of the subscriptions is left. Codes, no words: the page says them
 * (web/src/planner-words.ts). Plain TypeScript.
 */
import type { DatabaseSync } from 'node:sqlite';
import type { KeeperFinding } from './keeper.ts';
import type { OutcomeRow, Repair } from './keeper-outcome.ts';
import { agentCanStart, inProgress, isOwnersStep, type WorkGraphNode, type WorkGraphRecord } from './live-index.ts';
import type { Unowned } from './solution-look.ts';
import type { UsageProvider } from './usage-allowance.ts';

export type NextWhy = 'repair' | 'bug' | 'begun' | 'record' | 'new';
export type LookWhy =
  'stopped' | 'wait-over' | 'waits-for-owner' | 'waits-for-nobody' | 'still' | 'approval' | 'repository';

export interface PlanLine<Why> {
  /** The step (repo:ID). */
  step: string | null;
  project: string | null;
  /** Empty: a step whose title the live index does not have. */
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
/** The room on a subscription: the share left of its tightest window; null when it was not measured. */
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
  /** F-256-T29: every step that can start, in the order of `next`, which names only the first of each reason. */
  order?: string[];
  look: PlanLine<LookWhy>[];
  /**
   * What it was made without: a project the live index could not read, `usage`, the findings of a project
   * (`findings:PROJECT`) or of all (`findings`); absent when all was read.
   */
  unread?: string[];
  /** F-256-T45: how many open steps another may have overtaken, as src/overtaken.ts finds them; not yet judged. */
  overtaken?: number;
  /** What each list leaves out: only the first of each reason are named. */
  more: Partial<Record<NextWhy | LookWhy, number>>;
}
export interface PlanFacts {
  nodes: readonly WorkGraphNode[];
  /** How far each record is, as the live index counts it. */
  records: readonly Pick<WorkGraphRecord, 'id' | 'steps' | 'stepsDone'>[];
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
const NEXT_ORDER: readonly NextWhy[] = ['repair', 'bug', 'begun', 'record', 'new'];
/** With less than this left on every measured subscription, small steps go first inside an area. */
const LITTLE_LEFT = 25;
const SMALL_HOURS = 2;
/** The owner's limit for a window. */
const FULL_FROM = 90;

const finished = (n: WorkGraphNode) => n.state === 'done' || ['implemented', 'verified', 'closed'].includes(n.status);

/** What the owner said yes to, and on which page: the reason beside it says the rest in his language. */
function yes(what: string): string {
  const [, page, name] = /^(\S+): agreed on .*?, and no step carries it out: (.*)$/s.exec(what) ?? [];
  // A record's number says nothing to him.
  const plain = (name ?? what).replace(/\s*\(?\b[A-Z]-\d{3}(?:-T\d{2})?\b\)?/g, '').trim();
  return page ? `${plain} (${page})` : plain;
}

export function roomOf(usage: readonly UsageProvider[], now: Date): Room[] {
  return usage.map((p) => {
    const fresh = p.windows.filter((w) => !w.stale && !(w.resetsAt && Date.parse(w.resetsAt) <= now.getTime()));
    const tightest = fresh.sort((a, b) => b.usedPercent - a.usedPercent)[0];
    return {
      provider: p.provider,
      left: tightest ? Math.max(0, 100 - Math.round(tightest.usedPercent)) : null,
      full: !!p.limitHit || (tightest?.usedPercent ?? 0) >= FULL_FROM,
      until: tightest?.resetsAt ?? null,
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

  const records = new Map(f.records.map((r) => [r.id, r]));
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
    const r = records.get(`${n.repo}:${n.parent}`);
    return r?.stepsDone ? line(n, 'record', { n: r.stepsDone, of: r.steps }) : line(n, 'new', { area: n.area });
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
          : { step: id, project: x.project, title: '', hours: null, why: 'wait-over', since: x.since },
      );
    }
    if (x.kind === 'approvals-open')
      look.push({ step: null, project: x.project, title: yes(x.what), hours: null, why: 'approval', since: x.since });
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
    next: first(next, NEXT_ORDER),
    order: NEXT_ORDER.flatMap((w) => next.flatMap((l) => (l.why === w && l.step ? [l.step] : []))),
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

/** A plan older than this is not followed. */
const FOLLOW_MS = 3 * 3_600_000;

/** F-256-T29: each step's place in the order of a plan fresh enough to follow; undefined: no plan to follow. */
export function planOrder(plan: Plan | null, now: Date): ReadonlyMap<string, number> | undefined {
  if (!plan?.order || now.getTime() - Date.parse(plan.at) > FOLLOW_MS) return undefined;
  return new Map(plan.order.map((step, i) => [step, i]));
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

/** The planner's last try: why it was not whole, and since when none was. */
export interface PlanLook {
  at: string;
  why: string | null;
  since: string | null;
}

/** The newest plan and when it was made: the proof that the planner did its round. */
export class PlanStore {
  private readonly db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(
      'CREATE TABLE IF NOT EXISTS plans(one INTEGER PRIMARY KEY CHECK(one=1),at TEXT NOT NULL,plan TEXT NOT NULL)',
    );
    db.exec(
      'CREATE TABLE IF NOT EXISTS plan_looks(one INTEGER PRIMARY KEY CHECK(one=1),at TEXT NOT NULL,why TEXT,since TEXT)',
    );
  }
  keep(plan: Plan): void {
    this.db.prepare('INSERT OR REPLACE INTO plans VALUES(1,?,?)').run(plan.at, JSON.stringify(plan));
  }
  /** The try ended: whole, or why it was not. */
  looked(why: string | null, now: Date): void {
    const at = now.toISOString();
    const before = why === null ? null : (this.lastLook()?.since ?? at);
    this.db.prepare('INSERT OR REPLACE INTO plan_looks VALUES(1,?,?,?)').run(at, why?.slice(0, 300) ?? null, before);
  }
  lastLook(): PlanLook | null {
    const row = this.db.prepare('SELECT at,why,since FROM plan_looks').get();
    return row ? { ...(row as unknown as PlanLook) } : null;
  }
  last(): Plan | null {
    const row = this.db.prepare('SELECT plan FROM plans').get() as { plan: string } | undefined;
    return row ? (JSON.parse(row.plan) as Plan) : null;
  }
}

/** F-256-T29: the order of the newest plan, when it is fresh enough to follow. */
export const nextUp = (db: DatabaseSync, now = new Date()): ReadonlyMap<string, number> | undefined =>
  planOrder(new PlanStore(db).last(), now);
