/**
 * F-185-T42: a repository over its open-PR limit holds its own steps, never the queue. A batch whose every step stands
 * there gets the next steps of other repositories beside them, under the same Save. Plain TypeScript.
 */
import type { DateLanguage } from './dates.ts';
import { whoActs } from './job-rules.ts';
import type { QueueBatch } from './queue-store.ts';
import { OPEN_PR_LIMIT, prWait, type OpenPrCount, type PrWait } from './queues.ts';

/** A queue that found no room is not looked at again before this. */
const ROOM_AGAIN_MS = 10 * 60_000;
/** F-185-T76: how often the owner is told that a repository has too many open ones in all. */
const PILE_AGAIN_MS = 24 * 60 * 60_000;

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

/** F-185-T76: what the owner is told when a repository is over the limit of all its open pull requests. */
function pileText(w: PrWait, language: DateLanguage): string {
  const list = (w.still ?? []).map((s) => whoActs(s, language)).join(', ');
  return language === 'it'
    ? `${w.repo} ha ${w.open} pull request aperte (limite ${w.limit}): le code non iniziano altro lavoro lì. ${list ? `Ferme: ${list}.` : 'Nessuna è ferma: aspettano la revisione o l’unione.'}`
    : `${w.repo} has ${w.open} open pull requests (limit ${w.limit}): the queues start no other work there. ${list ? `These do not move: ${list}.` : 'None is stuck: they wait for their review or their landing.'}`;
}

/** Asks for room once, then again after a while. */
export class RoomAsks {
  private readonly until = new Map<number, number>();
  private readonly told = new Map<string, number>();
  /** F-185-T76: tells the owner, once a day, of each repository over the limit of all its open pull requests. */
  piles(
    counts: ReadonlyMap<string, OpenPrCount>,
    now: Date,
    deps: { prLimit?: number; language(): DateLanguage; quiet?(now: Date): boolean },
    say: (text: string, undo: () => void) => void,
  ): void {
    for (const [repo, count] of counts) {
      const wait = prWait(repo, count, deps.prLimit);
      if (!wait?.all || wait.draftCap !== undefined) continue;
      if (now.getTime() < (this.told.get(repo) ?? 0) + PILE_AGAIN_MS || deps.quiet?.(now)) continue;
      this.told.set(repo, now.getTime());
      say(pileText(wait, deps.language()), () => this.told.delete(repo));
    }
  }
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
 * the queue may take it or nothing is open. `passed`: another open step's repository is known to have room, so its
 * steps go first; one not counted yet says neither.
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
