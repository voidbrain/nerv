import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { serviceFixture } from './mac-service-fixture.ts';
import {
  applyService,
  planService,
  processIdentity,
  serviceReceipt,
  type ServiceReceipt,
} from '../src/node-lifecycle-execution.ts';
import { nervUpdate } from '../src/nerv-update.ts';
import { processAlive } from '../src/node-lifecycle-apply.ts';
import { releaseUnresolvedStop } from '../src/lifecycle-unresolved-stop.ts';
import { exitWithOwner } from './fixtures/exit-with-owner.ts';

// B-270: a descendant still exiting when the service leaves launchd made the stop fail at once, left the operation
// uncertain and fenced every later update until a hand-made lifecycle-release. Real processes, fixture service manager.
const supported = { skip: process.platform === 'win32' || process.getuid?.() === 0 };
const A = 'a'.repeat(40);
const B = 'b'.repeat(40);

const child = (code: string): ChildProcess =>
  spawn(process.execPath, ['-e', exitWithOwner() + code], { stdio: 'ignore' });
const exited = (c: ChildProcess) =>
  new Promise<NodeJS.Signals | null>((done) => c.once('exit', (_code, signal) => done(signal)));
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const end = (pids: number[]) => {
  for (const pid of pids)
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      /* already gone */
    }
};
/** A child that writes `mark` when it gets SIGTERM, then exits (`exit`) or keeps running. */
const onTerm = (mark: string, exit: boolean, life = 'setInterval(() => {}, 1000)') =>
  `process.on('SIGTERM', () => { require('node:fs').writeFileSync(${JSON.stringify(mark)}, 'term');${exit ? ' process.exit(0);' : ''} }); ${life}; ${exitWithOwner()}`;

/**
 * A process tree like a service's: a detached root (its own process group, as launchd starts a service) whose children
 * share its group, unless `detached` gives one its own group (as an EVA job's sandbox gets).
 */
async function tree(children: { code: string; detached?: boolean }[]): Promise<{ root: number; pids: number[] }> {
  const script =
    exitWithOwner() +
    "const { spawn } = require('node:child_process');" +
    `const pids = ${JSON.stringify(children)}.map((c) => spawn(process.execPath, ['-e', c.code], { stdio: 'ignore', detached: !!c.detached }).pid);` +
    "process.stdout.write(JSON.stringify(pids) + '\\n'); setInterval(() => {}, 1000);";
  const root = spawn(process.execPath, ['-e', script], { stdio: ['ignore', 'pipe', 'ignore'], detached: true });
  const line = await new Promise<string>((done) => root.stdout!.once('data', (d) => done(String(d))));
  root.stdout!.destroy();
  root.unref();
  return { root: root.pid!, pids: JSON.parse(line) as number[] };
}

async function running(f: ReturnType<typeof serviceFixture>) {
  const install = await planService(f.host, 'install');
  assert.equal((await applyService(f.host, install, install.digest)).state, 'completed');
}

test(
  'B-270: the stop waits for a descendant exiting just after the service, ends one that stays with SIGTERM and one that ignores it with SIGKILL',
  supported,
  async () => {
    const f = serviceFixture();
    const mark = (name: string) => join(f.directory, name);
    const s = await tree([
      { code: onTerm(mark('late'), true, 'setTimeout(() => {}, 700)') },
      { code: onTerm(mark('stays'), true) },
      { code: onTerm(mark('hard'), false) },
    ]);
    const [late, stays, hard] = s.pids as [number, number, number];
    try {
      await running(f);
      f.setPids([s.root, late, stays, hard], s.root);
      const stop = await planService(f.host, 'stop');
      assert.deepEqual(stop.blockers, []);
      assert.deepEqual(stop.before.pids, [s.root, late, stays, hard]);
      assert.equal((await applyService(f.host, stop, stop.digest)).state, 'completed');
      assert.equal(existsSync(mark('late')), false, 'the late descendant exited on its own, without a signal');
      assert.equal(readFileSync(mark('stays'), 'utf8'), 'term', 'the descendant that stayed got SIGTERM');
      assert.equal(readFileSync(mark('hard'), 'utf8'), 'term', 'the descendant that ignored SIGTERM got it first');
      assert.ok(![late, stays, hard].some(alive), 'SIGKILL ended the one that ignored SIGTERM');
    } finally {
      end([s.root, ...s.pids]);
      f.close();
    }
  },
);

test(
  "B-270-T01: signals reach only the service's own processes, each still the one recorded before the stop",
  supported,
  async () => {
    const f = serviceFixture();
    const mark = (name: string) => join(f.directory, name);
    const s = await tree([
      { code: onTerm(mark('own'), true) },
      // An EVA job's sandbox: detached, so it has its own process group; running agent work is never killed.
      { code: onTerm(mark('eva'), false), detached: true },
      // A pid whose process changed between the record and the signal (pid reuse).
      { code: onTerm(mark('reused'), false) },
    ]);
    // A foreground root that is not the service (a test's `node src/cli.ts serve`) and its child.
    const foreground = await tree([{ code: onTerm(mark('foreground'), false) }]);
    const [own, eva, reused] = s.pids as [number, number, number];
    const fgChild = foreground.pids[0]!;
    try {
      await running(f);
      f.setPids([s.root, own, eva, reused, fgChild], s.root);
      let reads = 0;
      f.host.identity = async (pid) =>
        pid === reused ? (reads++ ? 'another process' : 'the recorded process') : processIdentity(pid);
      const stop = await planService(f.host, 'stop');
      assert.deepEqual(stop.blockers, []);
      await assert.rejects(applyService(f.host, stop, stop.digest), (e: Error) => {
        assert.match(e.message, /A selected descendant remains alive/);
        for (const pid of [eva, reused, fgChild]) assert.match(e.message, new RegExp(`\\b${pid}\\b`));
        assert.doesNotMatch(e.message, new RegExp(`\\b${own}\\b`));
        return true;
      });
      assert.equal(readFileSync(mark('own'), 'utf8'), 'term', "the service's own descendant got SIGTERM");
      for (const [name, pid] of [
        ['eva', eva],
        ['reused', reused],
        ['foreground', fgChild],
      ] as const) {
        assert.equal(existsSync(mark(name)), false, `${name} (pid ${pid}) was never signalled`);
        assert.ok(alive(pid), `${name} (pid ${pid}) still runs`);
      }
      assert.equal((serviceReceipt(f.host, stop.digest) as ServiceReceipt).state, 'uncertain');
    } finally {
      end([s.root, ...s.pids, foreground.root, ...foreground.pids]);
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

      // B-270-T01: the service registered again refuses the release, even with the exact fence.
      f.setManager(true);
      const again = await nervUpdate({ host: f.host, git }, { check: false, releaseStop: failed.fence });
      assert.equal(again.ok, false);
      assert.match(again.lines.join('\n'), /the service, registered or running again/);
      assert.equal((serviceReceipt(f.host, stop.digest) as ServiceReceipt).state, 'uncertain');
      f.setManager(false);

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

test(
  'B-270-T01: a pid this user may not signal (EPERM) counts as alive: the stop fails cleanly and nothing is released while it or the handler lives',
  supported,
  async () => {
    assert.equal(processAlive(1), true, 'pid 1 answers EPERM to a user: alive, not an error');
    const f = serviceFixture();
    try {
      await running(f);
      f.setPids([1]);
      const stop = await planService(f.host, 'stop');
      assert.deepEqual(stop.blockers, []);
      await assert.rejects(applyService(f.host, stop, stop.digest), /A selected descendant remains alive \(pid 1\)/);
      const failed = serviceReceipt(f.host, stop.digest) as ServiceReceipt;
      assert.equal(failed.state, 'uncertain');
      assert.ok(failed.recovery?.some((line) => line.includes(`nerv update --release-stop ${failed.fence}`)));

      // The handler is this test process, still alive: even the exact fence releases nothing.
      const report = await nervUpdate({ host: f.host, git }, { check: false, releaseStop: failed.fence });
      assert.equal(report.ok, false);
      const text = report.lines.join('\n');
      assert.match(text, new RegExp(`the process that ran the stop \\(pid ${process.pid}\\)`));
      assert.match(text, /planned process pid 1\b/);
      await assert.rejects(releaseUnresolvedStop(f.host, failed.fence), /still has/);
      assert.equal((serviceReceipt(f.host, stop.digest) as ServiceReceipt).state, 'uncertain');
    } finally {
      f.close();
    }
  },
);

test(
  'B-286-T01: a child the service starts or ends between preview and apply does not refuse the stop; a new child is stopped too',
  supported,
  async () => {
    const f = serviceFixture();
    const mark = (name: string) => join(f.directory, name);
    const s = await tree([{ code: onTerm(mark('ends'), true) }, { code: onTerm(mark('later'), true) }]);
    const [ends, later] = s.pids as [number, number];
    try {
      await running(f);
      f.setPids([s.root, ends], s.root);
      const stop = await planService(f.host, 'stop');
      assert.deepEqual(stop.blockers, []);
      // Between preview and apply one child ends and another starts (a tools process, a model call).
      f.setPids([s.root, later], s.root);
      assert.equal((await applyService(f.host, stop, stop.digest)).state, 'completed');
      assert.equal(readFileSync(mark('later'), 'utf8'), 'term', 'the child started after the plan was stopped too');
      assert.equal(alive(later), false);
    } finally {
      end([s.root, ...s.pids]);
      f.close();
    }
  },
);

test(
  'B-286-T01: another service process (a restart between preview and apply) still refuses the stop',
  supported,
  async () => {
    const f = serviceFixture();
    const first = await tree([]);
    const second = await tree([]);
    try {
      await running(f);
      f.setPids([first.root], first.root);
      const stop = await planService(f.host, 'stop');
      f.setPids([second.root], second.root);
      await assert.rejects(applyService(f.host, stop, stop.digest), /Service evidence changed; make a fresh plan/);
    } finally {
      end([first.root, second.root]);
      f.close();
    }
  },
);

test(
  'B-290-T01: release compares each planned pid by the identity recorded before the stop; a pid now another process counts as gone',
  supported,
  async () => {
    const f = serviceFixture();
    const s = await tree([{ code: 'setInterval(() => {}, 1000)' }]);
    const reused = s.pids[0]!;
    try {
      await running(f);
      f.setPids([s.root, reused], s.root);
      const stop = await planService(f.host, 'stop'),
        path = join(f.directory, 'stop.json');
      writeFileSync(path, JSON.stringify(stop));
      // The stop runs in another process (its handler then exits). The planned child reads as the recorded process
      // before the stop and as another one at the signal (pid reuse), so it is not signalled and the stop fails.
      const code =
        'const {serviceFixture}=await import(' +
        JSON.stringify(new URL('./mac-service-fixture.ts', import.meta.url).href) +
        ');const {applyService}=await import(' +
        JSON.stringify(new URL('../src/node-lifecycle-execution.ts', import.meta.url).href) +
        ");const {readFileSync}=await import('node:fs');const f=serviceFixture(" +
        JSON.stringify(f.directory) +
        ');let reads=0;f.host.identity=async(pid)=>pid===process.pid?"neutral-handler":pid===' +
        reused +
        '?(reads++?"another process":"the recorded process"):pid===' +
        s.root +
        '?"the service root":undefined;const p=JSON.parse(readFileSync(' +
        JSON.stringify(path) +
        ",'utf8'));await applyService(f.host,p,p.digest);";
      assert.throws(
        () => execFileSync(process.execPath, ['--input-type=module', '-e', code], { stdio: 'pipe' }),
        /A selected descendant remains alive/,
      );
      const failed = serviceReceipt(f.host, stop.digest) as ServiceReceipt;
      assert.equal(failed.state, 'uncertain');
      assert.equal(alive(reused), true, 'the pid still runs, now as another process');
      // B-488: a pid that runs but cannot be read may still be the planned process: nothing is released.
      f.host.identity = async () => undefined;
      await assert.rejects(
        releaseUnresolvedStop(f.host, failed.fence),
        new RegExp(`still has .*planned process pid ${reused}`),
      );
      assert.equal((serviceReceipt(f.host, stop.digest) as ServiceReceipt).state, 'uncertain');
      delete f.host.identity;
      // Here the pid's identity is the real one, not the one recorded: it is another process, so the stop releases.
      const released = await releaseUnresolvedStop(f.host, failed.fence);
      assert.equal(released.state, 'released');
    } finally {
      end([s.root, ...s.pids]);
      f.close();
    }
  },
);

test(
  "B-286-T01 review: a detached child started between preview and apply is not the service's: the stop completes and leaves it",
  supported,
  async () => {
    const f = serviceFixture();
    const mark = (name: string) => join(f.directory, name);
    // Its own process group (setsid), as an EVA job's sandbox gets.
    const s = await tree([{ code: onTerm(mark('detached'), false), detached: true }]);
    const detached = s.pids[0]!;
    try {
      await running(f);
      f.setPids([s.root], s.root);
      const stop = await planService(f.host, 'stop');
      assert.deepEqual(stop.blockers, []);
      f.setPids([s.root, detached], s.root);
      assert.equal((await applyService(f.host, stop, stop.digest)).state, 'completed');
      assert.equal(existsSync(mark('detached')), false, 'the detached child got no signal');
      assert.equal(alive(detached), true);
    } finally {
      end([s.root, ...s.pids]);
      f.close();
    }
  },
);
