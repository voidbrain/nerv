/**
 * F-256-T12, F-256-T13, F-256-T16, F-256-T17, F-258-T10: what the running NERV does with the project keepers: their watches, one after a look
 * for what comes of each finding, the planner, the estimator, and their repairs as the coding queues read them. Plain TypeScript.
 */
import type { DatabaseSync } from 'node:sqlite';
import { readConfig } from './config.ts';
import type { Switches } from './config-switches.ts';
import { estimatorOf } from './estimator.ts';
import type { GitFolder } from './git-panel.ts';
import { keeperReaders } from './keeper-readers.ts';
import { KeeperRepairs } from './keeper-repair.ts';
import { keeperRoundOf } from './keeper-round.ts';
import { KeeperWatch } from './keeper-watch.ts';
import { KeeperStore } from './keeper.ts';
import type { WorkGraphNode } from './live-index.ts';
import { PlanStore, type Plan } from './planner.ts';
import { plannerOf } from './planner-round.ts';
import { lookDay, repairDay, repairsOff } from './repair-day.ts';
import { fewDrafts, type OpenPrCount } from './queues.ts';
import { researcherOf } from './research-runner.ts';

type Nerv = Parameters<typeof keeperRoundOf>[1] &
  Parameters<typeof researcherOf>[1] &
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
  const prLimit = () => (nerv.home ? readConfig(nerv.home).queueOpenPrLimit : undefined);
  const readers = keeperReaders({ index: nerv, folders, known: allowed, db: () => db, prLimit });
  const watch = new KeeperWatch(db, readers, () => nerv.scheduleSettings().timeZone);
  const round = keeperRoundOf(db, nerv);
  return [
    { tick: () => watch.tick().finally(() => round.tick()) },
    researcherOf(db, nerv),
    plannerOf(db, nerv),
    estimatorOf(db, nerv, allowed),
  ];
}

const known = new WeakMap<DatabaseSync, KeeperRepairs>();
/** The repairs, for the queues: before the live index's steps, and how a start card names one. */
export function repairSteps(
  db: DatabaseSync,
  allowed: () => string[],
  /** config.json: with the repairs off, or no room left in the day, none is offered. */
  settings: () => Switches = () => ({}),
  language: () => 'en' | 'it' = () => 'en',
  /** A repository's open pull requests; undefined while nobody counted them. */
  openPrs: (repo: string) => OpenPrCount | undefined = () => undefined,
): { first(): WorkGraphNode[]; onCard(step: string): ReturnType<KeeperRepairs['onCard']> } {
  const repairs = known.get(db) ?? new KeeperRepairs(db, new KeeperStore(db));
  known.set(db, repairs);
  const room = () => {
    const limits = settings();
    const day = repairDay(db, limits);
    return !repairsOff(db, limits) && !day.full ? day.limit - day.ran : 0;
  };
  const looks = () => {
    const { ran, limit } = lookDay(db);
    return { room: limit - ran, few: (repo: string) => fewDrafts(openPrs(repo)) };
  };
  return {
    first: () => repairs.nodes(allowed(), room(), new Date(), looks()),
    onCard: (step) => repairs.onCard(step, language()),
  };
}

export { nextUp } from './planner.ts';
/** The planner's newest proposals; null before its first round. */
export const lastPlan = (db: DatabaseSync): Plan | null => new PlanStore(db).last();
