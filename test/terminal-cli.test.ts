// F-174-T72: the real `nerv serve` with the terminal host as a job of its own, as on the owner's Mac: a terminal goes on
// through a stop and a kill of the service, and NERV starts and answers when launchd or the host does not. A folder of
// the test is the account's home, and launchctl is a stand-in (test/fixtures/scratch-mac.mjs).
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';
import { ownerSession } from './fixtures/owner-session.ts';
import { until } from './fixtures/terminal-host.ts';

const mac = { skip: process.platform === 'darwin' ? false : 'launchd and node-pty' };
const file = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const COMMAND = ['--import', file('fixtures/scratch-mac.mjs'), file('../src/cli.ts')];
const TOKEN = 't'.repeat(32);
/** The fields the test reads, of whichever answer it asked for. */
interface Answer {
  id: string;
  ticket: string;
  terminals: { id: string }[];
  rejoining?: true;
}

const alive = (pid: number) => spawnSync('/bin/kill', ['-0', String(pid)]).status === 0;

async function place(t: TestContext) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'c')));
  const env = { PATH: '/usr/bin:/bin', HOME: home, SHELL: '/bin/sh', LANG: 'C', NERV_OLLAMA: 'http://127.0.0.1:9' };
  const services: ChildProcess[] = [];
  const hosts = new Set<number>();
  const host = () => {
    const state = join(home, 'job.json');
    const pid = existsSync(state) ? (JSON.parse(readFileSync(state, 'utf8')) as { pid: number }).pid : 0;
    if (pid) hosts.add(pid);
    return pid;
  };
  /** The whole group, as launchd ends what a job of its leaves. */
  const kill = (service: ChildProcess, signal: NodeJS.Signals) => {
    try {
      process.kill(-service.pid!, signal);
    } catch {
      /* it has ended */
    }
  };
  t.after(async () => {
    for (const service of services) kill(service, 'SIGKILL');
    host();
    // A host that is asked to end takes its shells with it.
    for (const pid of hosts) if (alive(pid)) process.kill(pid, 'SIGTERM');
    for (let i = 0; i < 80 && [...hosts].some(alive); i++) await new Promise((done) => setTimeout(done, 50));
    for (const pid of hosts) if (alive(pid)) process.kill(pid, 'SIGKILL');
    rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  const init = spawnSync(process.execPath, [...COMMAND, 'init'], { env, encoding: 'utf8' });
  assert.equal(init.status, 0, init.stderr);
  const taken = createServer().listen(0, '127.0.0.1');
  await new Promise((done) => taken.once('listening', done));
  const { port } = taken.address() as AddressInfo;
  await new Promise((done) => taken.close(done));
  const data = join(home, '.nerv');
  writeFileSync(join(data, 'config.json'), JSON.stringify({ port, language: 'en', timeZone: 'UTC' }));
  writeFileSync(join(data, 'token'), TOKEN + '\n', { mode: 0o600 });
  const origin = `http://127.0.0.1:${port}`;

  const serve = async () => {
    const service = spawn(process.execPath, [...COMMAND, 'serve'], {
      env,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    services.push(service);
    let said = '';
    for (const out of [service.stdout, service.stderr]) out.setEncoding('utf8').on('data', (d: string) => (said += d));
    for (const end = Date.now() + 30_000; !said.includes(origin);) {
      assert.ok(service.exitCode === null && Date.now() < end, `NERV starts: ${said}`);
      await new Promise((done) => setTimeout(done, 50));
    }
    const session = await ownerSession(origin, TOKEN);
    const ask = async (method: string, path = '', body?: object) => {
      const answer = await fetch(`${origin}/api/terminals${path}`, {
        method,
        headers: { authorization: `Bearer ${session}`, 'content-type': 'application/json' },
        ...(body && { body: JSON.stringify(body) }),
      });
      return { status: answer.status, body: (await answer.json()) as Answer };
    };
    const end = async (signal: NodeJS.Signals) => {
      if (signal === 'SIGKILL') kill(service, signal);
      else service.kill(signal);
      await until(() => service.exitCode !== null || service.signalCode !== null, `it ends at ${signal}`);
      kill(service, 'SIGKILL');
    };
    /** A window on a terminal: what it shows from its kept output on. */
    const show = async (id: string) => {
      const { ticket } = (await ask('POST', `/${id}/ticket`)).body;
      const page = {
        text: '',
        type: (line: string) => client.send(Buffer.from(line)),
        close: () => client.terminate(),
      };
      const client = new WebSocket(`${origin.replace('http', 'ws')}/terminal?ticket=${ticket}`, {
        headers: { origin },
      });
      client.on('error', () => {});
      t.after(() => client.terminate());
      let live = false;
      client.on('message', (d, binary) => {
        if (binary) page.text += String(d);
        else if (String(d).includes('"live"')) live = true;
      });
      await until(() => live, 'the window is live');
      return page;
    };
    return { ask, end, show, open: () => ask('POST', '', { folder: 'home' }), list: () => ask('GET') };
  };
  const broken = (what: 'launchctl' | 'host', on: boolean) =>
    on ? writeFileSync(join(home, `${what}-broken`), '') : rmSync(join(home, `${what}-broken`));
  return { serve, host, broken };
}
const numbers = (text: string) => [...text.matchAll(/^n(\d+)\r?$/gm)].map((m) => Number(m[1]));
const ids = (list: { body: Answer }) => list.body.terminals.map((x) => x.id);

test('a terminal goes on through SIGTERM and SIGKILL of nerv serve, each line once and in order', mac, async (t) => {
  const p = await place(t);
  let nerv = await p.serve();
  assert.deepEqual(ids(await nerv.list()), []);
  assert.equal(p.host(), 0, 'no host before the first terminal');
  const { status, body } = await nerv.open();
  assert.equal(status, 201, JSON.stringify(body));
  const { id } = body;
  const host = p.host();
  assert.ok(alive(host));
  let page = await nerv.show(id);
  page.type('i=0; while :; do i=$((i+1)); echo n$i; sleep 0.05; done\r');
  await until(() => numbers(page.text).length > 10, 'it writes');

  for (const signal of ['SIGTERM', 'SIGKILL'] as const) {
    const before = numbers(page.text).at(-1)!;
    await nerv.end(signal);
    await new Promise((done) => setTimeout(done, 400));
    nerv = await p.serve();
    assert.deepEqual(ids(await nerv.list()), [id], signal);
    assert.equal(p.host(), host, 'the same host');
    page = await nerv.show(id);
    await until(() => (numbers(page.text).at(-1) ?? 0) > before + 10, 'it goes on');
    const all = numbers(page.text);
    assert.deepEqual(
      all,
      all.map((_, n) => n + 1),
      `${signal}: every line once, in order`,
    );
  }
  assert.equal((await nerv.ask('DELETE', `/${id}`)).status, 200);
  await until(async () => ids(await nerv.list()).length === 0, 'closed');
});

test('nerv serve starts and answers while launchd says nothing, and while the host cannot start', mac, async (t) => {
  const p = await place(t);
  let nerv = await p.serve();
  p.broken('host', true);
  const failed = await nerv.open();
  assert.equal(failed.status, 503, JSON.stringify(failed.body));
  assert.deepEqual(ids(await nerv.list()), []);
  p.broken('host', false);
  const opened = await nerv.open();
  assert.equal(opened.status, 201, 'the next one opens');
  const { id } = opened.body;

  // launchd says nothing, but the host answers.
  await nerv.end('SIGTERM');
  p.broken('launchctl', true);
  nerv = await p.serve();
  assert.deepEqual(ids(await nerv.list()), [id]);

  // Neither answers: NERV says so within its 3 seconds, ends nothing on its own word, and joins once launchd does.
  await nerv.end('SIGTERM');
  process.kill(p.host(), 'SIGKILL');
  nerv = await p.serve();
  const started = Date.now();
  const silent = await nerv.list();
  assert.ok(Date.now() - started < 6_000, 'an answer in time');
  assert.equal(silent.body.rejoining, true);
  assert.equal((await nerv.open()).status, 503);
  p.broken('launchctl', false);
  await until(async () => !(await nerv.list()).body.rejoining, 'launchd says that no host runs');
  assert.equal((await nerv.open()).status, 201);
  assert.ok(alive(p.host()));
});
