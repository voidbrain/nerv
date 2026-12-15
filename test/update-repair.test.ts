// F-117-T03: `nerv update` repairs what the 2026-11-23 run left by hand: a defined but unloaded service is loaded and
// started instead of reported as up to date, and a dist/web older than the checkout is rebuilt before the service
// starts. Fixture service manager and fake git; nothing real runs. Neutral invented paths.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serviceFixture } from './mac-service-fixture.ts';
import {
  applyService,
  staleBuild,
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

test('F-117-T03 review: a build is stale only when its stamp names another commit; no stamp is unknown, not stale', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nerv-f117-'));
  try {
    const head = 'c'.repeat(40);
    const git = async () => head;
    mkdirSync(join(dir, 'dist/web/browser'), { recursive: true });
    writeFileSync(join(dir, 'dist/web/browser/index.html'), '<html></html>');
    // An old build file and a commit "in the future" (clock skew): no stamp, so not stale.
    utimesSync(join(dir, 'dist/web/browser/index.html'), new Date(0), new Date(0));
    assert.equal(await staleBuild(dir, async () => String(Math.floor(Date.now() / 1000) + 3600)), false);
    assert.equal(await staleBuild(dir, git), false, 'no stamp: unknown, not stale');
    writeFileSync(join(dir, 'dist/web/build-commit'), head + '\n');
    assert.equal(await staleBuild(dir, git), false, 'built from HEAD');
    // The checkout moved (forward or back) away from the commit the build was made from.
    writeFileSync(join(dir, 'dist/web/build-commit'), 'd'.repeat(40) + '\n');
    assert.equal(await staleBuild(dir, git), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test(
  'F-117-T03 review: a stale build that fails to rebuild still starts the service on the old one, and says so',
  supported,
  async () => {
    const f = serviceFixture();
    try {
      const install = await planService(f.host, 'install');
      await applyService(f.host, install, install.digest);
      const stop = await planService(f.host, 'stop');
      await applyService(f.host, stop, stop.digest);
      (f.controls as Record<string, unknown>).stale = true;
      f.setBeforeCommand((step) => {
        if (step === 'build') throw Error('npm run build failed');
      });
      const start = await planService(f.host, 'start');
      const done = await applyService(f.host, start, start.digest);
      assert.equal(done.state, 'completed');
      assert.equal((await f.host.inspect()).registration, 'owned');
      assert.ok(
        (done as { warnings?: string[] }).warnings?.some((w) => /rebuild failed.*older build/i.test(w)),
        JSON.stringify(done),
      );
    } finally {
      f.close();
    }
  },
);

test(
  'F-117-T03: the stop waits until launchd has released the service before the start goes on',
  supported,
  async () => {
    const f = serviceFixture();
    try {
      const install = await planService(f.host, 'install');
      await applyService(f.host, install, install.digest);
      // launchd keeps the service listed for a few reads after bootout, as it does while it releases it.
      const inspect = f.host.inspect.bind(f.host);
      let lagging = 0;
      const seen: string[] = [];
      f.host.inspect = async () => {
        const o = await inspect();
        if (lagging > 0 && o.registration === 'absent') {
          lagging--;
          seen.push('still listed');
          return { ...o, registration: 'owned', runtime: 'unknown' };
        }
        return o;
      };
      f.setBeforeCommand((step) => {
        if (step === 'unregister') lagging = 3;
        if (step === 'register') seen.push('register');
      });
      const stop = await planService(f.host, 'stop');
      assert.equal((await applyService(f.host, stop, stop.digest)).state, 'completed');
      assert.deepEqual(
        seen,
        ['still listed', 'still listed', 'still listed'],
        'the stop returned only once launchd let go',
      );
      const start = await planService(f.host, 'start');
      assert.deepEqual(start.blockers, []);
      await applyService(f.host, start, start.digest);
      assert.equal(seen.at(-1), 'register');
    } finally {
      f.close();
    }
  },
);

const upToDate = async (args: string[]) => {
  const ok = (out = '') => ({ status: 0, out, err: '' });
  if (args[0] === 'rev-parse') return ok(A);
  if (args[0] === 'ls-remote') return ok(`${A}\trefs/heads/main`);
  if (args[0] === 'cat-file') return ok();
  throw Error('unexpected git ' + args.join(' '));
};

test(
  'F-117-T03 review: nerv update never starts a service its last lifecycle stop stopped on purpose',
  supported,
  async () => {
    const f = serviceFixture();
    try {
      const install = await planService(f.host, 'install');
      await applyService(f.host, install, install.digest);
      const stop = await planService(f.host, 'stop');
      await applyService(f.host, stop, stop.digest);
      const report = await nervUpdate({ host: f.host, git: upToDate }, { check: false });
      assert.equal((await f.host.inspect()).registration, 'absent', 'still stopped');
      assert.match(report.lines.join('\n'), /stopped on purpose/);
    } finally {
      f.close();
    }
  },
);

test('F-117-T03 review: nerv update never starts a service nerv service stop stopped', async () => {
  const home = mkdtempSync(join(tmpdir(), 'nerv-f117-home-'));
  try {
    writeFileSync(join(home, 'service-stopped'), new Date().toISOString() + '\n');
    const host = {
      context: { userHome: home, home, source: join(home, 'app') },
      inspect: async () => ({ definition: 'owned', registration: 'absent', runtime: 'stopped', pids: [] }),
    } as unknown as ServiceHost;
    const order: string[] = [];
    const report = await nervUpdate(
      {
        host,
        git: upToDate,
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
    assert.deepEqual(order, []);
    assert.match(report.lines.join('\n'), /stopped on purpose/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
