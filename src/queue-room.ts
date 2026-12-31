/**
 * F-185-T42: a repository over its open-PR limit holds its own steps, never the queue. A batch whose every step stands
 * there gets the next steps of other repositories beside them, under the same Save. Plain TypeScript.
 */
import type { DatabaseSync } from 'node:sqlite';
import type { QueueBatch } from './queue-store.ts';
import { OPEN_PR_LIMIT, prWait, type OpenPrCount, type PrWait } from './queues.ts';
import { transaction } from './sqlite-transaction.ts';

/** A queue that found no room is not looked at again before this. */
const ROOM_AGAIN_MS = 10 * 60_000;

/** The repositories a queue takes no new step from now; one not counted yet is not among them. */
export function fullRepos(
  repos: Iterable<string>,
  count: (repo: string) => OpenPrCount | undefined,
  limit?: number,
): Set<string> {
  return new Set([...repos].filter((r) => prWait(r, count(r) ?? { open: 0 }, limit)));
}

/** The open-PR count of each step's repository that has a place free for a job. */
export function countsOf(
  steps: readonly string[],
  count: (repo: string) => OpenPrCount,
  free: (repo: string) => boolean,
): Map<string, OpenPrCount> {
  const repos = new Set(steps.map((s) => s.slice(0, s.indexOf(':'))));
  return new Map([...repos].filter(free).map((r) => [r, count(r)]));
}

/** Adds steps at the end of a queue's open batch, so its own stay first. */
export function addToBatch(db: DatabaseSync, { queue, batch, steps }: QueueBatch, more: readonly string[]): void {
  const add = db.prepare("INSERT INTO queue_steps(queue, batch, position, step, state) VALUES(?, ?, ?, ?, 'open')");
  const undraft = db.prepare('DELETE FROM queue_drafts WHERE step = ?');
  transaction(db, () =>
    more.forEach((step, i) => {
      add.run(queue, batch, steps.length + i, step);
      undraft.run(step);
    }),
  );
}

/** Asks for room once, then again after a while. */
export class RoomAsks {
  private readonly until = new Map<number, number>();
  /** Whether the queue's batch got steps it can take now. */
  async found(
    queue: number,
    counts: ReadonlyMap<string, OpenPrCount>,
    now: Date,
    {
      room,
      prLimit,
    }: { room?(queue: number, full: readonly string[]): Promise<{ frozen: boolean }>; prLimit?: number },
  ): Promise<boolean> {
    if (!room || now.getTime() < (this.until.get(queue) ?? 0)) return false;
    this.until.set(queue, now.getTime() + ROOM_AGAIN_MS);
    try {
      return (await room(queue, [...fullRepos(counts.keys(), (r) => counts.get(r), prLimit)])).frozen;
    } catch (e) {
      console.error(
        `Queue ${queue} found no step of another repository: ${e instanceof Error ? e.message : String(e)}`,
      );
      return false;
    }
  }
}

/**
 * F-185-T11: the wait before the batch's next open step, from the open PR count of that step's repository; null when
 * the queue may take it or nothing is open. `passed`: another open step's repository is known to have room, so the queue
 * goes on; one not counted yet says neither.
 */
export function batchPrWait(
  b: QueueBatch | null,
  count: (repo: string) => OpenPrCount | undefined,
  limit = OPEN_PR_LIMIT,
): PrWait | null {
  const repos = [
    ...new Set(b?.steps.filter((s) => s.state === 'open').map((s) => s.step.slice(0, s.step.indexOf(':')))),
  ];
  if (!repos.length) return null;
  const wait = prWait(repos[0]!, count(repos[0]!) ?? { open: 0 }, limit);
  const hasRoom = (r: string) => {
    const n = count(r);
    return n !== undefined && !prWait(r, n, limit);
  };
  return wait && repos.slice(1).some(hasRoom) ? { ...wait, passed: true } : wait;
}

/** What the open-PR counts say to a queue: the wait of a batch, and which repositories are full. */
export function prRoom(count: (repo: string) => OpenPrCount | undefined, limit: () => number | undefined) {
  return {
    wait: (b: QueueBatch) => batchPrWait(b, count, limit()),
    full: (repos: readonly string[]) => fullRepos(repos, count, limit()),
  };
}
