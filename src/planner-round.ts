/** F-256-T17: the planner's round, once an hour after the keepers: the facts of the running NERV, one plan. */
import type { DatabaseSync } from 'node:sqlite';
import { allowanceReadings } from './agy-usage.ts';
import { KeeperRepairs } from './keeper-repair.ts';
import { KeeperStore } from './keeper.ts';
import { Lanes } from './lanes.ts';
import { runningStepIds, type LiveIndexGraphView } from './live-index.ts';
import { planNext, PlanStore } from './planner.ts';
import { QueueStore } from './queue-store.ts';
import { SolutionLook } from './solution-look.ts';
import { usageView } from './usage-allowance.ts';

const EVERY_MS = 3_600_000;

export function plannerOf(
  db: DatabaseSync,
  nerv: {
    home?: string | undefined;
    liveIndexGraph(): Promise<LiveIndexGraphView>;
    codingJobList(): Promise<Parameters<typeof runningStepIds>[0]>;
  },
): { tick(now?: Date): Promise<void> } {
  const store = new PlanStore(db);
  return {
    async tick(now = new Date()) {
      const last = store.last();
      if (last && now.getTime() - Date.parse(last.at) < EVERY_MS) return;
      const view = await nerv.liveIndexGraph();
      // Without the live index there is no new plan: the last one stands with its time, and grows late.
      if (view.state !== 'ready') return;
      const { nodes, records } = view.graph;
      const keepers = new KeeperStore(db);
      const repairs = new KeeperRepairs(db, keepers);
      const queues = new QueueStore(db);
      const usage = usageView(allowanceReadings(nerv.home), now.getTime());
      const worked = db.prepare('SELECT step,max(coalesce(ended,started)) AS at FROM queue_jobs GROUP BY step').all();
      const plan = planNext(
        {
          nodes,
          records,
          taken: new Set([
            ...runningStepIds(await nerv.codingJobList()),
            ...queues.heldSteps(nodes, now).taken,
            ...new Lanes(db).held(),
          ]),
          worked: new Map((worked as { step: string; at: string }[]).map((w) => [w.step, w.at])),
          findings: keepers.view(now).flatMap((p) => p.findings),
          outcomes: repairs.outcomes(),
          repairs: repairs.repairs(),
          unowned: new SolutionLook(db).found(),
          usage: usage.state === 'ready' ? usage.providers : [],
        },
        now,
      );
      store.keep(plan);
    },
  };
}
