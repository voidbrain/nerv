// F-049-T07: EVA-00, EVA-01 and EVA-02 on the runner, each class's profile proved against its own limits, and each
// limit shown to fail through a sandbox-exec that drops the profile (test/fixtures/eva/unconfined-sandbox-exec).
import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join, parse } from 'node:path';
import {
  EVA_DENIED_LOCAL_PORTS,
  buildEvaBwrapArgs,
  buildEvaSeatbeltProfile,
  runEvaJob,
  type EvaJobEvent,
} from '../src/eva-runner.ts';
import type { EvaClass } from '../src/pilots.ts';

const isDarwinWithSandbox = process.platform === 'darwin' && existsSync('/usr/bin/sandbox-exec');
const UNCONFINED = join(import.meta.dirname, 'fixtures', 'eva', 'unconfined-sandbox-exec');
const scratch = (name: string) => realpathSync(mkdtempSync(join(tmpdir(), `nerv-class-${name}-`)));
const NERV_HOME = scratch('nerv-home');
after(() => rmSync(NERV_HOME, { recursive: true, force: true }));
async function listener(host = '127.0.0.1'): Promise<{ server: Server; port: number; heard: () => number }> {
  let n = 0;
  const server = createServer((s) => {
    n++;
    s.end();
  });
  await new Promise<void>((done) => server.listen(0, host, done));
  return { server, port: (server.address() as { port: number }).port, heard: () => n };
}

/** Runs attempts in a job of `evaClass`; each `t(name, fn)` records fn's value or "DENIED:<code>". */
async function probe(
  evaClass: EvaClass,
  attempts: string,
  opts: { unconfined?: boolean; writablePaths?: string[]; egress?: { localhost?: number[]; anyHost?: number[] } },
) {
  const events: EvaJobEvent[] = [];
  const code = [
    'const fs = require("node:fs"), net = require("node:net");',
    'const r = {};',
    'const t = (k, f) => { try { r[k] = String(f()); } catch (e) { r[k] = "DENIED:" + (e.code ?? e.message); } };',
    'const connect = (k, port, host = "127.0.0.1") => { const s = net.connect(port, host); s.on("connect", () => { r[k] = "CONNECTED"; s.destroy(); }); s.on("error", (e) => { r[k] = "DENIED:" + e.code; }); };',
    attempts,
    'setTimeout(() => { console.log(JSON.stringify(r)); process.exit(0); }, 800);',
  ].join('\n');
  const result = await runEvaJob({
    jobId: `class-${evaClass}`,
    evaClass,
    command: process.execPath,
    args: ['-e', code],
    timeoutMs: 15_000,
    ...(opts.unconfined ? { sandboxExecPath: UNCONFINED } : {}),
    ...(opts.writablePaths ? { writablePaths: opts.writablePaths } : {}),
    // F-265-T10: a job with a network names NERV's home, whose apps.json closes the apps' ports.
    ...(opts.egress ? { egress: opts.egress, nervStateDir: NERV_HOME } : {}),
    onEvent: (e) => events.push(e),
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(
    events.map((e) => [e.phase, e.evaClass]),
    [
      ['started', evaClass],
      ['completed', evaClass],
    ],
  );
  assert.equal(result.workspaceDiscarded, true);
  return JSON.parse(result.stdout.trim()) as Record<string, string>;
}

describe('F-049-T07: each class gets only what its profile allows', () => {
  it('a class is refused network or writes it may not have, and no class reaches NERV’s own ports', () => {
    const base = { workspaceDir: '/tmp/w', hostHomeDir: '/tmp/h' };
    for (const cls of ['eva-03', 'eva-00'] as const) {
      assert.throws(() => buildEvaSeatbeltProfile(cls, { ...base, egress: { localhost: [8080] } }), /has no network/);
      assert.throws(() => buildEvaSeatbeltProfile(cls, { ...base, writablePaths: ['/tmp/x'] }), /own workspace/);
    }
    assert.throws(
      () => buildEvaSeatbeltProfile('eva-01', { ...base, egress: { anyHost: [443] } }),
      /only to localhost ports/,
    );
    for (const port of EVA_DENIED_LOCAL_PORTS)
      assert.throws(() => buildEvaSeatbeltProfile('eva-02', { ...base, egress: { anyHost: [port] } }), /NERV's own/);
    assert.throws(() => buildEvaSeatbeltProfile('eva-02', { ...base, egress: { anyHost: [0] } }), /1 to 65535/);
    // Every class: no Keychain, no inbound connections, NERV's ports denied, and only granted ports open.
    for (const cls of ['eva-03', 'eva-00', 'eva-01', 'eva-02'] as const) {
      const p = buildEvaSeatbeltProfile(cls, base);
      assert.match(p, /\(deny mach-lookup \(global-name "com\.apple\.SecurityServer"\)/);
      assert.match(p, /\(deny network-inbound\)/);
      assert.match(p, /\(deny network-outbound \(remote ip "localhost:4317"\)\)/);
      assert.doesNotMatch(p, /\(allow network-outbound\)/, 'never all of the network');
    }
  });

  // Seatbelt profiles exist only on macOS; the paths and profile text this checks are macOS ones.
  it(
    'a granted path never re-opens $HOME, NERV state or a denied path (review of PR #558)',
    { skip: !isDarwinWithSandbox },
    () => {
      const home = scratch('home');
      const state = join(home, '.nerv');
      const secret = scratch('secret');
      try {
        const base = { workspaceDir: '/tmp/w', hostHomeDir: home, nervStateDir: state, deniedReadPaths: [secret] };
        // The root of the filesystem $HOME is on (`/`, or its drive on Windows): it holds $HOME.
        const root = parse(realpathSync(home)).root;
        for (const w of [home, state, root, join(home, 'Documents'), secret, join(secret, 'inner')])
          assert.throws(
            () => buildEvaSeatbeltProfile('eva-01', { ...base, writablePaths: [w] }),
            /no EVA class writes in \$HOME, NERV state or a denied path/,
            w,
          );
        for (const r of [root, state, join(state, 'keys'), secret])
          assert.throws(
            () => buildEvaSeatbeltProfile('eva-03', { ...base, readOnlyPaths: [r] }),
            /re-opens NERV state or a denied path/,
            r,
          );
        // A read-only path inside $HOME (the checkout, for instance) is still allowed, and state stays denied after it.
        const p = buildEvaSeatbeltProfile('eva-03', { ...base, readOnlyPaths: [join(home, 'repo')] });
        assert.ok(
          p.lastIndexOf(`(deny file-read* (subpath "${join(realpathSync(home), '.nerv').replaceAll('\\', '\\\\')}"))`) >
            p.lastIndexOf('(allow file-read*'),
          'state is denied after every allow',
        );
      } finally {
        rmSync(home, { recursive: true, force: true });
        rmSync(secret, { recursive: true, force: true });
      }
    },
  );

  for (const unconfined of [false, true]) {
    const how = unconfined ? 'get through the unconfined fixture' : 'are refused';
    it(`EVA-00: network and writes outside its workspace ${how}`, { skip: !isDarwinWithSandbox }, async () => {
      const net = await listener();
      const outside = scratch('outside');
      try {
        const r = await probe(
          'eva-00',
          [
            `t('workspace', () => { fs.writeFileSync('mine.txt', 'x'); return 'WROTE'; });`,
            `t('outside', () => { fs.writeFileSync(${JSON.stringify(join(outside, 'x'))}, 'x'); return 'WROTE'; });`,
            `connect('tcp', ${net.port});`,
          ].join('\n'),
          { unconfined },
        );
        assert.equal(r.workspace, 'WROTE', 'its own workspace is writable');
        assert.equal(r.outside === 'WROTE', unconfined);
        assert.equal(r.tcp === 'CONNECTED', unconfined);
        assert.equal(net.heard() > 0, unconfined);
      } finally {
        net.server.close();
        rmSync(outside, { recursive: true, force: true });
      }
    });

    it(
      `EVA-01: only its granted localhost port and granted path; any other port or path ${how}`,
      { skip: !isDarwinWithSandbox },
      async () => {
        const proxy = await listener(),
          other = await listener('::');
        const granted = scratch('granted'),
          outside = scratch('outside');
        try {
          const r = await probe(
            'eva-01',
            [
              `t('granted', () => { fs.writeFileSync(${JSON.stringify(join(granted, 'out.txt'))}, 'ok'); return 'WROTE'; });`,
              `t('outside', () => { fs.writeFileSync(${JSON.stringify(join(outside, 'x'))}, 'x'); return 'WROTE'; });`,
              `connect('proxy', ${proxy.port});`,
              `connect('other', ${other.port});`,
              `connect('other6', ${other.port}, '::1');`,
            ].join('\n'),
            { unconfined, writablePaths: [granted], egress: { localhost: [proxy.port] } },
          );
          assert.equal(r.granted, 'WROTE');
          assert.equal(readFileSync(join(granted, 'out.txt'), 'utf8'), 'ok');
          assert.equal(r.proxy, 'CONNECTED', 'the granted localhost port (its egress proxy) is reachable');
          assert.equal(r.outside === 'WROTE', unconfined);
          assert.equal(r.other === 'CONNECTED', unconfined);
          assert.equal(r.other6 === 'CONNECTED', unconfined, 'IPv6 loopback on a port it was not granted');
          assert.equal(other.heard() > 0, unconfined);
        } finally {
          proxy.server.close();
          other.server.close();
          rmSync(granted, { recursive: true, force: true });
          rmSync(outside, { recursive: true, force: true });
        }
      },
    );

    it(
      `EVA-02: its granted ports on any host and its granted path; others ${how}`,
      { skip: !isDarwinWithSandbox },
      async () => {
        const allowed = await listener(),
          other = await listener();
        const granted = scratch('granted');
        try {
          const r = await probe(
            'eva-02',
            [
              `t('granted', () => { fs.writeFileSync(${JSON.stringify(join(granted, 'out.txt'))}, 'ok'); return 'WROTE'; });`,
              `t('home', () => fs.readdirSync(${JSON.stringify(process.env.HOME)}).length >= 0 ? 'LISTED' : '');`,
              `connect('allowed', ${allowed.port});`,
              `connect('other', ${other.port});`,
            ].join('\n'),
            { unconfined, writablePaths: [granted], egress: { anyHost: [allowed.port] } },
          );
          assert.equal(r.granted, 'WROTE');
          assert.equal(r.allowed, 'CONNECTED');
          assert.equal(r.home === 'LISTED', unconfined, 'not even EVA-02 reads $HOME');
          assert.equal(r.other === 'CONNECTED', unconfined);
          assert.equal(other.heard() > 0, unconfined);
        } finally {
          allowed.server.close();
          other.server.close();
          rmSync(granted, { recursive: true, force: true });
        }
      },
    );
  }

  it('F-049-T10: buildEvaBwrapArgs enforces class network, PID, and path boundaries on Linux', () => {
    const base = { workspaceDir: '/tmp/w', hostHomeDir: '/tmp/h', command: '/usr/bin/node', args: ['-v'] };
    for (const cls of ['eva-03', 'eva-00'] as const) {
      const args = buildEvaBwrapArgs(cls, base);
      assert.ok(args.includes('--unshare-net'), `${cls} unshares network`);
      assert.ok(args.includes('--unshare-pid'), `${cls} unshares pid`);
      assert.ok(args.includes('--die-with-parent'), `${cls} dies with parent`);
      assert.throws(() => buildEvaBwrapArgs(cls, { ...base, egress: { localhost: [8080] } }), /has no network/);
      assert.throws(() => buildEvaBwrapArgs(cls, { ...base, writablePaths: ['/tmp/x'] }), /own workspace/);
    }
    const eva01 = buildEvaBwrapArgs('eva-01', { ...base, writablePaths: ['/tmp/granted'] });
    assert.ok(!eva01.includes('--unshare-net'), 'eva-01 allows localhost proxy');
    assert.ok(eva01.includes('/tmp/granted'), 'eva-01 binds granted writable path');
    assert.throws(() => buildEvaBwrapArgs('eva-01', { ...base, writablePaths: ['/tmp/h'] }), /writes in \$HOME/);
  });
});

describe('B-584: a job signals only what runs in its own sandbox', () => {
  for (const evaClass of ['eva-00', 'eva-01', 'eva-02', 'eva-03'] as const) {
    it(
      `${evaClass}: a process outside cannot be reached, a child of the job can`,
      {
        skip: !isDarwinWithSandbox,
      },
      async () => {
        const outside = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
        await once(outside, 'spawn');
        try {
          const r = await probe(
            evaClass,
            [
              `t("see", () => process.kill(${outside.pid}, 0));`,
              `t("stop", () => process.kill(${outside.pid}, "SIGTERM"));`,
              'const own = require("node:child_process").spawn("/bin/sleep", ["30"]);',
              'own.on("exit", (_, signal) => { r.own = signal; });',
              'own.on("spawn", () => own.kill());',
            ].join('\n'),
            {},
          );
          assert.deepEqual(r, { see: 'DENIED:EPERM', stop: 'DENIED:EPERM', own: 'SIGTERM' });
          assert.equal(outside.exitCode ?? outside.signalCode, null, 'it runs on');
        } finally {
          outside.kill('SIGKILL');
        }
      },
    );

    it(
      `${evaClass}: the time limit still ends the job and its children, also one that ignores SIGTERM`,
      {
        skip: !isDarwinWithSandbox,
      },
      async () => {
        const stubborn = 'process.on("SIGTERM", () => {}); setInterval(() => {}, 1000);';
        const job = [
          'const { spawn } = require("node:child_process");',
          `const child = (detached) => spawn(process.execPath, ["-e", ${JSON.stringify(stubborn)}], { detached, stdio: "ignore" }).pid;`,
          'console.log(JSON.stringify([process.pid, child(false), child(true)]));',
          stubborn,
        ].join('\n');
        const result = await runEvaJob({
          jobId: `limit-${evaClass}`,
          evaClass,
          command: process.execPath,
          args: ['-e', job],
          timeoutMs: 4000,
        });
        assert.equal(result.timedOut, true);
        const pids = JSON.parse(result.stdout.trim()) as number[];
        assert.equal(pids.length, 3);
        for (const pid of pids) assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' }, `${pid} has ended`);
        assert.deepEqual(result.survivors, []);
      },
    );
  }
});
