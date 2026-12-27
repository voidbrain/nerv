import { Service, computed, effect, inject, signal, untracked } from '@angular/core';
import type { QueueHealth } from '../../src/queue-idle.ts';
import { LiveFeed } from './live-feed.ts';
import { Session } from './session.ts';

/** The pass that obeys a control ends a little after its answer: the health is read again then (B-545). */
const AGAIN_MS = [3_000, 10_000];

/** F-185-T21: runs `read` each time the dashboard stream says that a queue changed, while the caller lives. */
export function onQueuesMoved(read: () => void): void {
  const moved = inject(LiveFeed).queuesMoved;
  const before = untracked(moved);
  effect(() => {
    if (moved() !== before) untracked(read);
  });
}

/** F-221-T03: each queue's health (GET /api/queues/health) as the page read it last, one reading for all its parts. */
@Service()
export class QueueHealthReading {
  private readonly session = inject(Session);
  /** Null until read, and when the last read failed. */
  readonly health = signal<ReadonlyMap<number, QueueHealth> | null>(null);
  /** F-185-T21: how many queues run a job now; null when that was not read. */
  readonly working = computed(() => {
    const health = this.health();
    return health && [...health.values()].filter((h) => h.state === 'working').length;
  });
  private again: ReturnType<typeof setTimeout>[] = [];

  constructor() {
    onQueuesMoved(() => void this.read());
  }

  async read(): Promise<void> {
    try {
      const { queues } = (await this.session.request('queues/health')) as { queues: QueueHealth[] };
      this.health.set(new Map(queues.map((h) => [h.queue, h])));
    } catch {
      this.health.set(null);
    }
  }

  readSoon(): void {
    this.again.forEach(clearTimeout);
    this.again = AGAIN_MS.map((ms) => setTimeout(() => void this.read(), ms));
    void this.read();
  }
}
