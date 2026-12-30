/**
 * F-256-T12, F-256-T16, F-256-T17, F-258-T10: what the running NERV does by the hour or the day for its projects: the project
 * keepers' look, the researcher, the planner and the estimator. Plain TypeScript.
 */
import type { DatabaseSync } from 'node:sqlite';
import { estimatorOf } from './estimator.ts';
import type { GitFolder } from './git-panel.ts';
import { keeperReaders } from './keeper-readers.ts';
import { KeeperWatch } from './keeper-watch.ts';
import { PlanStore, type Plan } from './planner.ts';
import { plannerOf } from './planner-round.ts';
import { researcherOf } from './research-runner.ts';

type Nerv = Parameters<typeof researcherOf>[1] &
  Parameters<typeof plannerOf>[1] &
  Parameters<typeof keeperReaders>[0]['index'];

/** The watches of the base that watches for the others. */
export function keeperTasks(
  db: DatabaseSync,
  nerv: Nerv,
  folders: () => readonly GitFolder[],
  /** The projects NERV may work in. */
  allowed: () => string[],
): { tick(): Promise<void> }[] {
  const readers = keeperReaders({ index: nerv, folders, known: allowed, db: () => db });
  const watch = new KeeperWatch(db, readers, () => nerv.scheduleSettings().timeZone);
  return [watch, researcherOf(db, nerv), plannerOf(db, nerv), estimatorOf(db, nerv, allowed)];
}

/** The planner's newest proposals; null before its first round. */
export const lastPlan = (db: DatabaseSync): Plan | null => new PlanStore(db).last();
