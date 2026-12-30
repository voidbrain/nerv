/** NERV's own pages as the updater reads them after an update. Neutral invented data. */
import { queueHealth, trackIdle, type QueueCause, type QueueIdleStatus } from '../../src/queue-idle.ts';

export const T = Date.parse('2030-03-10T01:45:00Z');

/** The pages while the one queue has waited for `causes` for some minutes. */
export function pages(causes: readonly QueueCause[], minutes: number) {
  const status: QueueIdleStatus = { queue: 1, control: null, batch: 5, job: null, wait: 'invented', causes };
  let since = new Map<number, string>();
  for (let m = 0; m <= minutes; m++) since = trackIdle(since, [status], 3, new Date(T + m * 60_000));
  const queues = queueHealth([status], since, new Date(T + minutes * 60_000), 'en');
  return async (path: string) => {
    if (path === '/') return '';
    if (path === '/api/live-index/health') return { state: 'ready', projects: [{ repo: 'alpha' }] };
    if (path === '/api/live-index/graph') return { state: 'ready', graph: { nodes: [{ id: 'alpha:F-001' }] } };
    return path === '/api/queues/health' ? { queues } : { state: 'ready' };
  };
}
