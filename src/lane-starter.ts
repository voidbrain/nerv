import { codingJobArgs } from './coding-job-start.ts';
import type { LaneStart } from './lanes.ts';
import type { ActReply, OwnerAction } from './runtime-api.ts';

/** After a start that could not reach the gate (a fetch failed, the service was busy), its repository waits this long. */
const BACKOFF_MS = 5 * 60_000;

/**
 * F-223-T06: the lane starter. While a lane is active, it proposes `coding.start_job` for the next step of each of its
 * repositories whose previous lane job has ended, through the gate like any start (Casper, the ledger), marked with the
 * lane so the gate may cover it. It decides nothing itself: what is not covered becomes the owner's card and stops the
 * lane (src/lanes.ts).
 */
export class LaneStarter {
  private readonly inFlight = new Set<string>();
  private readonly waitUntil = new Map<string, number>();
  private timer: NodeJS.Timeout | undefined;
  private ticking: Promise<void> | undefined;
  private readonly deps: {
    next: () => Promise<LaneStart[]>;
    act: (action: OwnerAction) => Promise<ActReply>;
    now?: () => number;
  };
  constructor(deps: {
    next: () => Promise<LaneStart[]>;
    act: (action: OwnerAction) => Promise<ActReply>;
    now?: () => number;
  }) {
    this.deps = deps;
  }

  /** One pass: every start due now, in parallel across repositories; one at a time per repository. */
  tick(): Promise<void> {
    this.ticking ??= this.pass().finally(() => (this.ticking = undefined));
    return this.ticking;
  }

  private async pass(): Promise<void> {
    const now = this.deps.now?.() ?? Date.now();
    const starts = await this.deps.next().catch(() => [] as LaneStart[]);
    await Promise.all(
      starts.map(async (s) => {
        const key = `${s.laneId}:${s.repoId}`;
        if (this.inFlight.has(key) || (this.waitUntil.get(key) ?? 0) > now) return;
        this.inFlight.add(key);
        try {
          await this.deps.act({
            request: `Lane ${s.laneId}: start ${s.stepId} in ${s.repoId} with claude-sdk`,
            tool: 'coding.start_job',
            args: { ...codingJobArgs({ repoId: s.repoId, stepId: s.stepId, agent: 'claude-sdk', model: s.model }) },
            stage: 'production',
            lane: s.laneId,
          });
          this.waitUntil.delete(key);
        } catch {
          this.waitUntil.set(key, now + BACKOFF_MS);
        } finally {
          this.inFlight.delete(key);
        }
      }),
    );
  }

  start(everyMs = 15_000): void {
    this.timer ??= setInterval(() => void this.tick(), everyMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }
}
