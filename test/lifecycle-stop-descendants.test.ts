import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { serviceFixture } from './mac-service-fixture.ts';
import { applyService, planService, serviceReceipt, type ServiceReceipt } from '../src/node-lifecycle-execution.ts';
import { nervUpdate } from '../src/nerv-update.ts';

// B-270: a descendant still exiting when the service leaves launchd made the stop fail at once, left the operation
// uncertain and fenced every later update until a hand-made lifecycle-release. Real processes, fixture service manager.
const supported = { skip: process.platform === 'win32' || process.getuid?.() === 0 };
const A = 'a'.repeat(40);
const B = 'b'.repeat(40);

const child = (code: string): ChildProcess => spawn(process.execPath, ['-e', code], { stdio: 'ignore' });
const exited = (c: ChildProcess) =>
  new Promise<NodeJS.Signals | null>((done) => c.once('exit', (_code, signal) => done(signal)));

async function running(f: ReturnType<typeof serviceFixture>) {
  const install = await planService(f.host, 'install');
  assert.equal((await applyService(f.host, install, install.digest)).state, 'completed');
}

test(
  'B-270: the stop waits for a descendant exiting just after the service and ends one that stays with SIGTERM',
  supported,
  async () => {
    const f = serviceFixture();
    const late = child('setTimeout(() => {}, 700)');
    const stays = child('setInterval(() => {}, 1000)');
    try {
      await running(f);
      f.setPids([late.pid!, stays.pid!]);
      const stop = await planService(f.host, 'stop');
      assert.deepEqual(stop.blockers, []);
      assert.deepEqual(stop.before.pids, [late.pid, stays.pid]);
      const lateExit = exited(late),
        staysExit = exited(stays);
      assert.equal((await applyService(f.host, stop, stop.digest)).state, 'completed');
      assert.equal(await lateExit, null, 'the late descendant exited on its own');
      assert.equal(await staysExit, 'SIGTERM', 'the descendant that stayed got SIGTERM');
    } finally {
      late.kill('SIGKILL');
      stays.kill('SIGKILL');
      f.close();
    }
  },
);

/** A fake git for nerv update: the install folder is at A, origin/main at B, one commit behind. */
const git = async (args: string[]) => {
  const ok = (out = '') => ({ status: 0, out, err: '' });
  if (args[0] === 'rev-parse') return ok(A);
  if (args[0] === 'ls-remote') return ok(`${B}\trefs/heads/main`);
  if (args[0] === 'cat-file' || args[0] === 'fetch') return ok();
  if (args[0] === 'merge-base') return { status: 1, out: '', err: 'no' };
  if (args[0] === 'rev-list') return ok('1');
  throw Error('unexpected git ' + args.join(' '));
};

test(
  'B-270: a stop that still fails names its recovery; nerv update releases it once nothing planned is alive, then updates',
  supported,
  async () => {
    const f = serviceFixture();
    // A descendant whose identity cannot be read is never signalled, so the bounded wait ends in a failed stop.
    const stuck = child('setInterval(() => {}, 1000)');
    try {
      await running(f);
      f.setPids([stuck.pid!]);
      const stop = await planService(f.host, 'stop'),
        path = join(f.directory, 'stop.json');
      writeFileSync(path, JSON.stringify(stop));
      const code =
        'const {serviceFixture}=await import(' +
        JSON.stringify(new URL('./mac-service-fixture.ts', import.meta.url).href) +
        ');const {applyService}=await import(' +
        JSON.stringify(new URL('../src/node-lifecycle-execution.ts', import.meta.url).href) +
        ");const {readFileSync}=await import('node:fs');const f=serviceFixture(" +
        JSON.stringify(f.directory) +
        ');f.host.identity=async(pid)=>pid===process.pid?"neutral-handler":undefined;const p=JSON.parse(readFileSync(' +
        JSON.stringify(path) +
        ",'utf8'));await applyService(f.host,p,p.digest);";
      assert.throws(
        () => execFileSync(process.execPath, ['--input-type=module', '-e', code], { stdio: 'pipe' }),
        /A selected descendant remains alive/,
      );
      const failed = serviceReceipt(f.host, stop.digest) as ServiceReceipt;
      assert.equal(failed.state, 'uncertain');
      assert.ok(
        failed.recovery?.some((line) => line.includes(`nerv update --release-stop ${failed.fence}`)),
        JSON.stringify(failed.recovery),
      );

      const alive = await nervUpdate({ host: f.host, git }, { check: false });
      assert.equal(alive.ok, false);
      assert.match(alive.lines.join('\n'), new RegExp(`pid ${stuck.pid}`));
      assert.doesNotMatch(alive.lines.join('\n'), /--release-stop/, 'no offer while a planned process is alive');

      const gone = exited(stuck);
      stuck.kill('SIGKILL');
      await gone;
      const offer = await nervUpdate({ host: f.host, git }, { check: false });
      assert.equal(offer.ok, false);
      assert.match(offer.lines.join('\n'), new RegExp(`nerv update --release-stop ${failed.fence}`));
      assert.equal(
        (serviceReceipt(f.host, stop.digest) as ServiceReceipt).state,
        'uncertain',
        'an offer changes nothing',
      );

      const wrong = await nervUpdate({ host: f.host, git }, { check: false, releaseStop: failed.fence + 1 });
      assert.equal(wrong.ok, false);
      assert.equal((serviceReceipt(f.host, stop.digest) as ServiceReceipt).state, 'uncertain', 'only the named fence');

      const updated = await nervUpdate({ host: f.host, git }, { check: false, releaseStop: failed.fence });
      assert.equal(updated.ok, true, updated.lines.join('\n'));
      assert.equal((serviceReceipt(f.host, stop.digest) as ServiceReceipt).state, 'released');
      assert.equal((await f.host.inspect()).revision, B);
      assert.equal((await f.host.inspect()).registration, 'owned');
    } finally {
      stuck.kill('SIGKILL');
      f.close();
    }
  },
);
