// B-444-T05 (#1941 Windows run): a worker.run reply was still unknown after its 2 s budget. Hypothesis tried: in the served
// runtime the worker's gate wires the peer seats, whose lookup reads the registry's bases (a nervous-process call) only to
// learn that this base is not the main one. This guard PASSES today (a held kaji.bases/kaji.main on the worker does not
// delay a reminders.add run), so that is not the cause for this tool; the cause is still open (see the B-444 record).
// The fixture is test/fixtures/worker-link.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture, item, wait } from './fixtures/worker-link.ts';
test(
  'B-444-T05: a worker.run result does not wait for the worker base reading the registry',
  { timeout: 30000 },
  async () => {
    const f = await fixture(60000, 60000);
    try {
      await f.start();
      // As `serve` wires it: the worker base's gate has peer seats.
      f.rb.usePeerSeats({ verdict: () => Promise.reject(Error('a worker base asks no peer seat')) }, () => ({}), 1000);
      const call = f.rb.nervous.call.bind(f.rb.nervous);
      f.rb.nervous.call = async (method, params = {}, timeout) => {
        if (method === 'kaji.bases' || method === 'kaji.main') await wait(1500);
        return call(method, params, timeout);
      };
      const started = performance.now();
      assert.equal(((await f.main.run('NERV-02', item(201), 1000)) as { outcome: string }).outcome, 'grant');
      assert.ok(performance.now() - started < 1000, 'the run waited for the worker base reading the registry');
    } finally {
      await f.close();
    }
  },
);
