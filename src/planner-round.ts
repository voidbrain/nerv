/** F-256-T17: the planner's round, once an hour after the keepers: the facts of the running NERV, one plan. */
import type { DatabaseSync } from 'node:sqlite';
import { allowanceReadings } from './agy-usage.ts';
import { readConfig } from './config.ts';
import { KeeperRepairs } from './keeper-repair.ts';
import { KeeperStore } from './keeper.ts';
import { Lanes } from './lanes.ts';
import { runningStepIds, type LiveIndexGraphView } from './live-index.ts';
import { findOvertaken } from './overtaken.ts';
import { planNext, PlanStore, type Plan } from './planner.ts';
import { QueueStore } from './queue-store.ts';
import { repairsOff } from './repair-day.ts';
import { SolutionLook } from './solution-look.ts';
import { usageView, type UsageProvider } from './usage-allowance.ts';

const EVERY_MS = 3_600_000;
const USAGE = 'the use of the subscriptions';
/** The kinds of finding a plan is made of (src/planner.ts). */
const FINDINGS: readonly string[] = ['approvals-open', 'waits-on-done'];
/** What a plan was made without, in words. */
const said = (part: string): string => {
  if (part === 'usage') return USAGE;
  const [what, project] = part.split(':');
  return what === 'findings' ? `the findings of ${project ?? 'the projects'}` : part;
};

/** A read that failed, in words the owner's page and message can say in his language. */
const part = async <T>(what: string, read: () => T | Promise<T>): Promise<T> => {
  try {
    return await read();
  } catch (e) {
    console.error(`Planner: ${what}: ${e instanceof Error ? e.message : String(e)}`);
    throw new Error(`${what} could not be read`);
  }
};

export function plannerOf(
  db: DatabaseSync,
  nerv: {
    home?: string | undefined;
    liveIndexGraph(): Promise<LiveIndexGraphView>;
    codingJobList(): Promise<Parameters<typeof runningStepIds>[0]>;
    /** The readings of the subscriptions; absent: those of this Mac. */
    allowances?(): ReturnType<typeof allowanceReadings>;
  },
): { tick(now?: Date): Promise<void> } {
  const store = new PlanStore(db);
  const make = async (now: Date): Promise<Plan> => {
    const view = await part('the live index', async () => {
      const read = await nerv.liveIndexGraph();
      if (read.state !== 'ready') throw new Error(read.state);
      return read;
    });
    const { nodes, records } = view.graph;
    const unread = view.unknown.map((u) => u.repo);
    let usage: UsageProvider[] = [];
    try {
      const read = nerv.allowances?.() ?? allowanceReadings(nerv.home, () => unread.push('usage'));
      const all = usageView(read, now.getTime());
      if (all.state === 'ready') usage = all.providers;
    } catch {
      unread.push('usage');
    }
    const jobs = await part('the jobs at work', () => nerv.codingJobList());
    return part('what NERV keeps of the queues and the findings', () => {
      const queues = new QueueStore(db);
      const keepers = new KeeperStore(db);
      const repairs = new KeeperRepairs(db, keepers);
      const worked = db.prepare('SELECT step,max(coalesce(ended,started)) AS at FROM queue_jobs GROUP BY step').all();
      const looks = keepers.view(now);
      // A project nobody looked at, or whose look failed or is too old, has no findings to plan with.
      const projects = [...new Set([...nodes.map((n) => n.repo), ...looks.map((p) => p.project)])].sort();
      const blind = projects.filter((project) => {
        const look = looks.find((p) => p.project === project);
        return !look || look.unread.some((u) => FINDINGS.includes(u.kind));
      });
      if (blind.length)
        unread.push(...(blind.length === projects.length ? ['findings'] : blind.map((p) => `findings:${p}`)));
      const plan = planNext(
        {
          nodes,
          records,
          taken: new Set([...runningStepIds(jobs), ...queues.heldSteps(nodes, now).taken, ...new Lanes(db).held()]),
          worked: new Map((worked as { step: string; at: string }[]).map((w) => [w.step, w.at])),
          findings: looks.flatMap((p) => p.findings),
          outcomes: repairs.outcomes(),
          repairs: repairsOff(db, nerv.home ? readConfig(nerv.home) : {}) ? [] : repairs.repairs(),
          unowned: new SolutionLook(db).found(),
          usage,
        },
        now,
      );
      // The index holds titles and states only: steps are compared by their titles. What changed is what differs from
      // the last round of this run; the first round only checks the pins.
      const steps = nodes.filter((n) => n.kind === 'step').map((n) => ({ id: n.id, title: n.title, status: n.status }));
      const last = before;
      const changed = last ? steps.filter((s) => last.get(s.id) !== s.status).map((s) => s.id) : [];
      before = new Map(steps.map((s) => [s.id, s.status]));
      const overtaken = findOvertaken({
        steps,
        changed,
        pins: nodes.filter((n) => n.pinned).map((n) => n.id),
      }).length;
      return { ...plan, ...(unread.length ? { unread: [...new Set(unread)] } : {}), overtaken };
    });
  };
  let before: Map<string, string> | null = null;
  return {
    async tick(now = new Date()) {
      const last = store.last();
      if (last && now.getTime() - Date.parse(last.at) < EVERY_MS) return;
      let plan: Plan;
      try {
        plan = await make(now);
      } catch (e) {
        // There is no new plan: the last one stands with its time, and why is kept.
        store.looked((e as Error).message, now);
        return;
      }
      store.keep(plan);
      const { unread } = plan;
      store.looked(unread ? `made without ${unread.map(said).join(', ')}` : null, now);
    },
  };
}
