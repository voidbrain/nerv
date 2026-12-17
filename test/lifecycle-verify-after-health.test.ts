import { test } from 'node:test';
import assert from 'node:assert/strict';
import { serviceFixture } from './mac-service-fixture.ts';
import { applyService, planService } from '../src/node-lifecycle-execution.ts';

const supported = { skip: process.platform === 'win32' || process.getuid?.() === 0 };
const NEXT = 'c'.repeat(40);

test(
  'B-364-T03: an update whose service still looks to be starting before the health wait ends healthy once health passes',
  supported,
  async () => {
    const f = serviceFixture();
    try {
      const install = await planService(f.host, 'install');
      await applyService(f.host, install, install.digest);
      const stop = await planService(f.host, 'stop');
      await applyService(f.host, stop, stop.digest);

      // Like the 2026-12-17 receipt: the start step sees the service up once, then the manager reports it as
      // starting again (warm-up) until the health check has waited for it.
      const inspect = f.host.inspect.bind(f.host),
        health = f.host.health!.bind(f.host);
      let registered = false,
        seenUp = false,
        healthy = false;
      f.setBeforeCommand((step) => {
        if (step === 'register') registered = true;
      });
      f.host.inspect = async () => {
        const o = await inspect();
        if (!registered || healthy || o.runtime !== 'owned') return o;
        if (!seenUp) {
          seenUp = true;
          return o;
        }
        return { ...o, runtime: 'starting' as never, pids: [] };
      };
      f.host.health = async (p) => {
        const h = await health(p);
        healthy = true;
        return { ...h, waitedMs: 2719 };
      };

      const plan = await planService(f.host, 'update', NEXT),
        receipt = await applyService(f.host, plan, plan.digest);
      assert.equal(receipt.state, 'completed', JSON.stringify(receipt));
      assert.equal(receipt.health?.ok, true);
      assert.equal(receipt.steps.at(-1), 'verify:completed');
    } finally {
      f.close();
    }
  },
);
