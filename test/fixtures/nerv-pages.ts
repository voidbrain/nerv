/** NERV's own pages as the updater reads them after an update. Neutral invented data. */
import { queueHealth, trackIdle, type QueueCause, type QueueIdleStatus } from '../../src/queue-idle.ts';
import { Store } from '../../src/store.ts';
import { Updater } from '../../src/updater-role.ts';
import { lookAfter } from '../../src/updater-units.ts';

export const T = Date.parse('2030-03-10T01:45:00Z');

/** What a queue waits for, or that it runs a job or is paused. */
export type InventedQueue = readonly QueueCause[] | 'works' | 'paused';

/** The pages while each queue has been like that for some minutes. */
export function pages(first: InventedQueue, minutes: number, ...others: InventedQueue[]) {
  const statuses = [first, ...others].map((q, i): QueueIdleStatus => {
    const status = { queue: i + 1, control: null, batch: 5, job: null, wait: 'invented', causes: [] };
    if (q === 'works') return { ...status, job: { step: 'alpha:F-001', jobId: 'job-1', runner: 'claude' }, wait: null };
    return q === 'paused' ? { ...status, control: q, causes: [q] } : { ...status, causes: q };
  });
  let since = new Map<number, string>();
  for (let m = 0; m <= minutes; m++) since = trackIdle(since, statuses, 3, new Date(T + m * 60_000));
  const queues = queueHealth(statuses, since, new Date(T + minutes * 60_000), 'en');
  return async (path: string) => {
    if (path === '/') return '';
    if (path === '/api/live-index/health') return { state: 'ready', projects: [{ repo: 'alpha' }] };
    if (path === '/api/live-index/graph') return { state: 'ready', graph: { nodes: [{ id: 'alpha:F-001' }] } };
    return path === '/api/queues/health' ? { queues } : { state: 'ready' };
  };
}

/** What the updater does by itself after an update while the one queue waits for `causes`: `back a`, or nothing. */
export async function afterUpdate(causes: readonly QueueCause[]): Promise<string[]> {
  const [A, B] = ['a'.repeat(40), 'b'.repeat(40)];
  const store = new Store(':memory:');
  try {
    let runs = A;
    let minute = -5;
    const did: string[] = [];
    const updater = new Updater(store.db, {
      units: async () => [
        {
          id: 'nerv',
          name: 'NERV',
          target: 'NERV-11',
          running: async () => runs,
          newest: async (running) => ({ commit: B, since: running === B ? null : '2030-03-07T00:00:00Z' }),
          hold: async () => null,
          async back(to) {
            did.push(`back ${to[0]}`);
            runs = to;
          },
        },
      ],
      now: async () => ({ steps: { alpha: 1 }, moving: 1, idle: 0 }),
      look: (before) => lookAfter(pages(causes, minute), before),
      lacking: async () => ({ every: null, works: false }),
      policy: () => ({ enabled: true, channels: ['main'], targets: ['NERV-11'] }),
      timeZone: () => 'UTC',
      notify: () => undefined,
    });
    const round = async () => {
      store.watchPoll(new Date(T + minute * 60_000));
      await updater.tick(new Date(T + minute * 60_000));
    };
    await round();
    minute = 0;
    await round();
    runs = B; // its own schedule brought the new one
    for (minute = 5; minute <= 60; minute += 5) await round();
    return did;
  } finally {
    store.close();
  }
}
