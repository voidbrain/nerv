// F-185-T51: "runs again" is said when a job has started, and names it; a wait that is only no longer seen says
// nothing. Neutral invented data.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.ts';
import type { StallScan } from '../src/stall-notices.ts';
import { checkStalls, StallLedger } from '../src/stall-watch.ts';

const T0 = new Date('2026-12-14T09:00:00Z');
const at = (min: number) => new Date(T0.getTime() + min * 60_000);
const idle: StallScan = { stalls: [{ key: 'idle', kind: 'idle', what: ['alpha:S01'] }], unread: [] };
const none: StallScan = { stalls: [], unread: [] };
const briefs = (store: Store) =>
  (store.inbox() as { kind: string; message: string }[]).filter((d) => d.kind === 'brief').map((d) => d.message);

describe('moving again is told when a job started (F-185-T51)', () => {
  it('a wait that is only no longer seen says nothing; a job that started is named', async () => {
    const store = new Store(':memory:');
    try {
      const ledger = new StallLedger(store.db);
      let scan = idle;
      let started: { jobId: string; stepId: string | null; started: string; state: 'running' | 'not_started' }[] = [];
      const run = (min: number) =>
        checkStalls({
          ledger,
          scan: async () => scan,
          notify: async (m) => void store.addBrief(m, at(min)),
          jobs: () => started,
          language: 'en',
          timeZone: 'UTC',
          now: at(min),
        });
      await run(0);
      await run(60);
      // The wait is gone, but no job started: nothing is said.
      scan = none;
      await run(65);
      assert.equal(briefs(store).length, 1);
      // It recurs, and this time a job starts after it: the line names it.
      scan = idle;
      await run(120);
      await run(180);
      started = [
        { jobId: 'j0', stepId: 'alpha:S00', started: at(100).toISOString(), state: 'running' },
        { jobId: 'j1', stepId: 'alpha:S01', started: at(185).toISOString(), state: 'running' },
      ];
      scan = none;
      await run(190);
      assert.equal(
        briefs(store)[0],
        'Moving again:\n• An agent runs again: alpha:S01 started (none since today 11:00).',
      );
    } finally {
      store.close();
    }
  });
});
