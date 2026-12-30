/**
 * F-256-T12, F-256-T13, F-256-T16, F-256-T17: what the running NERV does with the project keepers: their watches, one after a look
 * for what comes of each finding, the planner, and their repairs as the coding queues read them. Plain TypeScript.
 */
import type { DatabaseSync } from 'node:sqlite';
import { readConfig } from './config.ts';
import type { GitFolder } from './git-panel.ts';
import { keeperReaders } from './keeper-readers.ts';
import { KeeperRepairs } from './keeper-repair.ts';
import { keeperRoundOf } from './keeper-round.ts';
import { KeeperWatch } from './keeper-watch.ts';
import { KeeperStore } from './keeper.ts';
import type { WorkGraphNode } from './live-index.ts';
import { PlanStore, type Plan } from './planner.ts';
import { plannerOf } from './planner-round.ts';
import { researcherOf } from './research-runner.ts';

const reposOf = (home: string | undefined) => (home ? (readConfig(home).codingRepos ?? []) : []).map((r) => r.id);

type Nerv = Parameters<typeof keeperRoundOf>[1] &
  Parameters<typeof researcherOf>[1] &
  Parameters<typeof plannerOf>[1] &
  Parameters<typeof keeperReaders>[0]['index'];

/** The watches of the base that watches for the others. */
export function keeperTasks(
  db: DatabaseSync,
  nerv: Nerv,
  folders: () => readonly GitFolder[],
): { tick(): Promise<void> }[] {
  const readers = keeperReaders({ index: nerv, folders, known: () => reposOf(nerv.home) });
  const watch = new KeeperWatch(db, readers, () => nerv.scheduleSettings().timeZone);
  const round = keeperRoundOf(db, nerv);
  return [{ tick: () => watch.tick().finally(() => round.tick()) }, researcherOf(db, nerv), plannerOf(db, nerv)];
}

const known = new WeakMap<DatabaseSync, KeeperRepairs>();
/** The repairs, for the queues: before the live index's steps, and what the job of one is told. */
export function repairSteps(
  db: DatabaseSync,
  home: string | undefined,
): { first(): WorkGraphNode[]; note(step: string): string | undefined } {
  const repairs = known.get(db) ?? new KeeperRepairs(db, new KeeperStore(db));
  known.set(db, repairs);
  return { first: () => repairs.nodes(reposOf(home)), note: (step) => repairs.note(step) };
}

/** The planner's newest proposals; null before its first round. */
export const lastPlan = (db: DatabaseSync): Plan | null => new PlanStore(db).last();
