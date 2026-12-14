// F-117-T03: `nerv update` repairs what the 2026-11-23 run left by hand: a defined but unloaded service is loaded and
// started instead of reported as up to date, and a dist/web older than the checkout is rebuilt before the service
// starts. Fixture service manager and fake git; nothing real runs. Neutral invented paths.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { serviceFixture } from './mac-service-fixture.ts';
import {
  applyService,
  planService,
  type ServiceHost,
  type ServicePlan,
  type ServiceReceipt,
} from '../src/node-lifecycle-execution.ts';
import { nervUpdate } from '../src/nerv-update.ts';

const supported = { skip: process.platform === 'win32' || process.getuid?.() === 0 };
const A = 'a'.repeat(40);

test(
  'F-117-T03: a start with a dist/web older than the checkout rebuilds it before the service starts',
  supported,
  async () => {
    const f = serviceFixture();
    try {
      const install = await planService(f.host, 'install');
      await applyService(f.host, install, install.digest);
      const stop = await planService(f.host, 'stop');
      await applyService(f.host, stop, stop.digest);
      (f.controls as Record<string, unknown>).stale = true;
      f.calls.length = 0;
      const start = await planService(f.host, 'start');
      assert.deepEqual(start.blockers, []);
      assert.equal((await applyService(f.host, start, start.digest)).state, 'completed');
      assert.deepEqual(f.calls, ['build', 'register']);
    } finally {
      f.close();
    }
  },
);

test('F-117-T03: nerv update on an up-to-date base starts a defined but unloaded service', async () => {
  const git = async (args: string[]) => {
    const ok = (out = '') => ({ status: 0, out, err: '' });
    if (args[0] === 'rev-parse') return ok(A);
    if (args[0] === 'ls-remote') return ok(`${A}\trefs/heads/main`);
    if (args[0] === 'cat-file') return ok();
    throw Error('unexpected git ' + args.join(' '));
  };
  const host = {
    context: {
      userHome: join('/', 'neutral'),
      home: join('/', 'neutral', '.nerv'),
      source: join('/', 'neutral', '.nerv-app'),
    },
    inspect: async () => ({ definition: 'owned', registration: 'absent', runtime: 'stopped', pids: [] }),
  } as unknown as ServiceHost;
  const order: string[] = [];
  const report = await nervUpdate(
    {
      host,
      git,
      plan: async (_h, action) => {
        order.push('plan ' + action);
        return { action, blockers: [], digest: 'd'.repeat(64) } as unknown as ServicePlan;
      },
      applyPlan: async (_h, p) => {
        order.push('apply ' + p.action);
        return { state: 'completed', digest: 'd'.repeat(64) } as unknown as ServiceReceipt;
      },
    },
    { check: false },
  );
  assert.equal(report.ok, true, report.lines.join('\n'));
  assert.deepEqual(order, ['plan start', 'apply start']);
  assert.match(report.lines.join('\n'), /defined but not loaded; started it/);
});
