// F-256-T13: the project keepers' round with invented projects: real tables, a fake GitHub, live index and model.
import { DatabaseSync } from 'node:sqlite';
import type { FindingKind } from '../../src/keeper-duties.ts';
import type { KeeperRepairs } from '../../src/keeper-repair.ts';
import { KeeperRound, type RoundDeps } from '../../src/keeper-round.ts';
import { KeeperStore, type Found, type Reading } from '../../src/keeper.ts';
import { QueueStore } from '../../src/queue-store.ts';

export const at = (iso: string) => new Date(iso);
export const NIGHT = '2030-03-10T01:00:00Z';
export const ALL = ['alpha', 'beta', 'gamma', 'delta', 'nerv', 'project-harness'];
export const one = (what: string, subject = 'x'): Found => ({ subject, what, clears: 'It is right.' });

export function keeperWorld(over: Partial<RoundDeps> = {}) {
  const db = new DatabaseSync(':memory:');
  const found = new KeeperStore(db);
  const told: string[] = [];
  const asked: string[] = [];
  const deps: RoundDeps = {
    graph: async () => ({ nodes: [], projects: ['alpha'] }),
    proof: async () => 'what the proof holds',
    read: async ({ prompt }) => (asked.push(prompt), { model: 'small-local', text: 'CONFIRM It is so.' }),
    merged: async () => '2030-03-10T02:05:00Z',
    evidence: async () => ({ text: 'The last failed run ended so: exit 1.' }),
    solution: { repositories: async () => ({ names: [] }), settings: async () => ({ names: [] }) },
    tell: async (message) => void told.push(message),
    timeZone: () => 'UTC',
    language: () => 'en',
    ...over,
  };
  const round = new KeeperRound(db, deps);
  const queues = new QueueStore(db);
  const look = (project: string, kind: FindingKind, reading: Found[] | Reading, iso = NIGHT) =>
    found.keep(project, { [kind]: Array.isArray(reading) ? { found: reading } : reading }, at(iso));
  const offered = () => round.repairs.nodes(ALL).filter((n) => n.state !== 'done');
  /** A queue of its own takes what is offered, and its job ends so. */
  let queue = 0;
  const work = (step: string, end: Parameters<QueueStore['progress']>[2] | 'failed' | 'interrupted', iso: string, model = 'big') => {
    const batch = queues.freeze(++queue, [step], at(iso));
    db.prepare(
      'INSERT INTO queue_jobs(queue,batch,step,job_id,runner,model,state,round,started,ended,cause) VALUES(?,?,?,?,?,?,?,1,?,?,?)',
    ).run(
      queue,
      batch.batch,
      step,
      `job-${queue}`,
      'claude',
      model,
      typeof end === 'string' ? end : 'ended',
      iso,
      iso,
      end === 'failed' ? 'crash' : null,
    );
    queues.progress(queue, step, typeof end === 'string' ? { state: 'skipped', note: 'crashed' } : end, at(iso));
  };
  const outcome = (project = 'alpha') => round.repairs.outcomes().filter((o) => o.project === project);
  return {
    db,
    found,
    round,
    queues,
    look,
    offered,
    work,
    outcome,
    told,
    asked,
    tick: (iso: string) => round.tick(at(iso)),
  };
}

/** NERV read what each repair that waits for it is told. */
export const handAll = (repairs: KeeperRepairs, now: Date) => {
  for (const { repair } of repairs.wanting(now)) repairs.hand(repair, { text: 'Its check failed: exit 1.' }, now);
};
