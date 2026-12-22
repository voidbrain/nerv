// F-265-T10: a job cannot reach the port of a registered app, by the sandbox or through its proxy
// (docs/decisions/app-contract.md, "Who can read or change an app's data on this Mac").
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { APPS_FILE, inspectApp, jobDeniedPorts, writeApps, type AppsPlace } from '../src/apps.ts';
import { buildAgentCommand } from '../src/coding-agents.ts';
import { startEgressProxy } from '../src/egress-proxy.ts';
import { buildEvaSeatbeltProfile, runEvaJob, type EvaJobSpec } from '../src/eva-runner.ts';
import { installStandIn } from './fixtures/stand-in-app/install.ts';

const posix = { skip: process.platform === 'win32' ? 'POSIX file owners and modes' : false };
const seatbelt = {
  skip: process.platform === 'darwin' && existsSync('/usr/bin/sandbox-exec') ? false : 'macOS sandbox-exec',
};

function homes(t: TestContext): { userHome: string; home: string } {
  const userHome = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-job-ports-')));
  chmodSync(userHome, 0o755);
  t.after(() => rmSync(userHome, { recursive: true, force: true }));
  const home = join(userHome, '.nerv');
  mkdirSync(home, { mode: 0o700 });
  return { userHome, home };
}
/** Registers the stand-in at `port`, as `nerv apps add` writes it. */
function register({ userHome, home }: { userHome: string; home: string }, port: number): void {
  const place: AppsPlace = { userHome, home, installs: [], uid: process.getuid?.() ?? 0, launchdFolders: [] };
  installStandIn(userHome);
  const { app, current, fingerprint } = inspectApp(place, 'standin');
  const moved = { ...app, address: `http://127.0.0.1:${port}` };
  writeApps(
    home,
    new Map([
      ['standin', { kind: 'mac', id: 'standin', app: moved, current, fingerprint }],
      ['site', { kind: 'site', id: 'site', name: 'A site', address: 'https://example.com/' }],
    ]),
  );
}
async function listener(t: TestContext): Promise<{ port: number; heard: () => number }> {
  let n = 0;
  const server = createServer((_req, res) => {
    n++;
    res.end('reached');
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => server.close());
  return { port: (server.address() as AddressInfo).port, heard: () => n };
}

/** What a job gets when it asks each port directly and through its proxy, when it has one. */
const ASK = `
const http = require('node:http');
const ask = (o) => new Promise((done) => {
  const req = http.get({ host: '127.0.0.1', agent: false, ...o }, (res) => { res.resume(); done(res.statusCode); });
  req.on('error', (e) => done(e.code));
});
(async () => {
  const out = {};
  const proxy = process.env.HTTP_PROXY && new URL(process.env.HTTP_PROXY);
  for (const port of process.argv.slice(1)) {
    out[port] = [await ask({ port })];
    if (proxy) {
      const auth = 'Basic ' + Buffer.from(proxy.username + ':' + decodeURIComponent(proxy.password)).toString('base64');
      out[port].push(await ask({ port: proxy.port, path: 'http://127.0.0.1:' + port + '/', headers: { 'proxy-authorization': auth } }));
    }
  }
  console.log(JSON.stringify(out));
})();`;
async function ask(
  ports: number[],
  spec: Pick<EvaJobSpec, 'evaClass' | 'nervStateDir' | 'egress' | 'scrollsEgressAllow'>,
) {
  const args = ['-e', ASK, ...ports.map(String)];
  const result = await runEvaJob({ jobId: 'job-ports', command: process.execPath, args, timeoutMs: 15_000, ...spec });
  assert.equal(result.exitCode, 0, result.stderr);
  return JSON.parse(result.stdout) as Record<string, (number | string)[]>;
}

test(
  "F-265-T10: the ports a job never reaches: the contract's, every registered app's and FPVBuddy's tools",
  posix,
  (t) => {
    const h = homes(t);
    // An app that was removed, or never registered, can still run.
    const fixed = [8787, 4310, 4330, 4340, 4350, 4360, 4390];
    assert.deepEqual(jobDeniedPorts(h.home), fixed);
    register(h, 4370);
    assert.deepEqual(jobDeniedPorts(h.home), [...fixed, 4370], 'a site has no port here');
    writeFileSync(join(h.home, APPS_FILE), '{');
    assert.throws(() => jobDeniedPorts(h.home), /cannot read apps\.json/);
  },
);

test('F-265-T10: the sandbox rule denies them after every allow, and a grant for one is refused', () => {
  const base = { workspaceDir: '/tmp/w', hostHomeDir: '/tmp/h', deniedLocalPorts: [8787, 4390] };
  const lines = buildEvaSeatbeltProfile('eva-02', { ...base, egress: { anyHost: [443] } }).split('\n');
  for (const port of [4317, 4319, 8787, 4390])
    assert.ok(
      lines.indexOf(`(deny network-outbound (remote ip "localhost:${port}"))`) >
        lines.indexOf('(allow network-outbound (remote ip "*:443"))'),
      String(port),
    );
  for (const egress of [{ anyHost: [4390] }, { localhost: [4390] }])
    assert.throws(() => buildEvaSeatbeltProfile('eva-02', { ...base, egress }), /an app on this machine/);
});

test('F-265-T10: the proxy refuses them although Scrolls allows them', async (t) => {
  const app = await listener(t);
  const free = await listener(t);
  const proxy = await startEgressProxy({
    allowedDestinations: [`127.0.0.1:${app.port}`, `127.0.0.1:${free.port}`],
    deniedPorts: [app.port],
  });
  t.after(() => proxy.close());
  const { username, password, port } = new URL(proxy.url);
  const authorization = `Basic ${Buffer.from(`${username}:${decodeURIComponent(password)}`).toString('base64')}`;
  const status = (options: { method: string; path: string }) =>
    new Promise<number | undefined>((done, fail) => {
      const req = request({
        host: '127.0.0.1',
        port,
        agent: false,
        headers: { 'proxy-authorization': authorization },
        ...options,
      });
      req.on('response', (res) => (res.resume(), done(res.statusCode)));
      req.on('connect', (res, socket) => (socket.destroy(), done(res.statusCode)));
      req.on('error', fail);
      req.end();
    });
  for (const [target, expected] of [
    [app.port, 403],
    [free.port, 200],
  ]) {
    assert.equal(await status({ method: 'GET', path: `http://127.0.0.1:${target}/` }), expected, `GET ${target}`);
    assert.equal(await status({ method: 'CONNECT', path: `127.0.0.1:${target}` }), expected, `CONNECT ${target}`);
  }
  assert.equal(app.heard(), 0);
});

test(
  'F-265-T10: a real job reaches its allowed port and not the app registered before it started',
  seatbelt,
  async (t) => {
    const h = homes(t);
    const app = await listener(t);
    const free = await listener(t);
    const job = {
      evaClass: 'eva-01',
      nervStateDir: h.home,
      scrollsEgressAllow: [`127.0.0.1:${app.port}`, `127.0.0.1:${free.port}`],
    } as const;
    assert.deepEqual((await ask([app.port], job))[app.port], ['EPERM', 200], 'the test can see the way out');
    register(h, app.port);
    const heard = app.heard();
    const answers = await ask([app.port, free.port], job);
    assert.deepEqual(answers, { [app.port]: ['EPERM', 403], [free.port]: ['EPERM', 200] });
    assert.equal(app.heard(), heard);
    await assert.rejects(
      ask([app.port], { evaClass: 'eva-02', nervStateDir: h.home, egress: { anyHost: [app.port] } }),
      /an app/,
    );
  },
);

test(
  'F-265-T10: a job with a network says where the register is; one that cannot be read lets none start',
  seatbelt,
  async (t) => {
    const h = homes(t);
    const { port } = await listener(t);
    const egress = { anyHost: [port] };
    await assert.rejects(ask([port], { evaClass: 'eva-02', egress }), /nervStateDir/);
    writeFileSync(join(h.home, APPS_FILE), '{');
    await assert.rejects(ask([port], { evaClass: 'eva-02', nervStateDir: h.home, egress }), /cannot read apps\.json/);
    const answers = await ask([port], { evaClass: 'eva-03', nervStateDir: h.home });
    assert.deepEqual(answers[port], ['EPERM'], 'a job without a network needs no register');
  },
);

test("F-265-T10: a Codex job keeps its closed network whatever the owner's own Codex settings say", () => {
  const { args } = buildAgentCommand('codex', { prompt: 'do X', worktree: '/w' });
  const at = args.indexOf('sandbox_workspace_write.network_access=false');
  assert.ok(at > 0);
  assert.equal(args[at - 1], '-c');
});
