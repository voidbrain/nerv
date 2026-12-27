// F-174-T72: the short moments of a connection to the terminal host: what is typed while NERV joins again keeps its order
// and a limit, an opening always gets an answer, and no list of terminals is too long for a frame.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  BASE_KINDS,
  TERMINAL_PROTOCOL,
  connectChannel,
  listenChannel,
  readSecret,
  unpackBytes,
  type FrameChannel,
} from '../src/terminal-channel.ts';
import { createSocketHostLink } from '../src/terminal-host-link.ts';
import { HOST_KIND_MODES, HOST_KINDS, MAX_NOTE_BYTES, startHostServer } from '../src/terminal-host-server.ts';
import type { HostEvent, HostLink } from '../src/terminals.ts';
import { fakeNodePty, openAtHost, until } from './fixtures/terminal-host.ts';

const posix = { skip: process.platform === 'win32' ? 'Unix domain sockets' : false };
const ID = '00000000-0000-4000-8000-000000000001';
const size = { cwd: '/invented', command: ['/bin/sh'], env: {}, cols: 80, rows: 24 };

/** A host that answers a join only as far as the test says. */
async function scripted(t: TestContext, onJoin: (channel: FrameChannel) => void) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'l')));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const place = { socketPath: join(home, 's'), secretPath: join(home, 'k') };
  const got: string[] = [];
  const server = await listenChannel({
    ...place,
    protocol: TERMINAL_PROTOCOL,
    kinds: HOST_KIND_MODES,
    onClient: (channel) =>
      channel.listen(
        ({ kind, bytes }) => {
          if (kind === HOST_KINDS.join) onJoin(channel);
          else if (kind === HOST_KINDS.input) got.push(unpackBytes(bytes!)!.data.toString());
          else got.push(Object.entries(HOST_KINDS).find(([, n]) => n === kind)![0]);
        },
        () => {},
      ),
  });
  t.after(() => server.close());
  return { place, got };
}
const joined = (channel: FrameChannel) =>
  channel.sendJson(HOST_KINDS.joined, { instance: 'one', terminals: [{ id: ID, open: true }] });

test('keys typed while NERV joins again arrive in their order, and no more of them than fit', posix, async (t) => {
  let host!: FrameChannel;
  const { place, got } = await scripted(t, (channel) => (host = channel));
  let answer!: () => void;
  const launchd = new Promise<void>((done) => (answer = done));
  const heard: string[] = [];
  const link = createSocketHostLink({
    ...place,
    ensureRunning: async () => {},
    isAlive: async () => (await launchd, true),
  })((e) => {
    heard.push(e.type);
    if (e.type === 'joined') type('2');
    if (e.type === 'ready') type('4');
  });
  t.after(() => link.stop());
  const type = (text: string) => link.send({ type: 'input', id: ID, data: Buffer.from(text) });
  const joining = link.joinExisting!();
  type('1');
  answer();
  await until(() => host !== undefined, 'the host is asked');
  joined(host);
  await until(() => heard.includes('joined'), 'joined');
  type('3');
  host.sendJson(HOST_KINDS.ready, { instance: 'one' });
  await joining;
  type('5');
  await until(() => got.length >= 5, 'every key');
  assert.deepEqual(got, ['1', '2', '3', '4', '5']);
});

test('too much typed while NERV joins again is dropped whole, and a Close still arrives', posix, async (t) => {
  const { place, got } = await scripted(t, (channel) => {
    joined(channel);
    channel.sendJson(HOST_KINDS.ready, { instance: 'one' });
  });
  const link = createSocketHostLink({ ...place, ensureRunning: async () => {}, isAlive: async () => true })(() => {});
  t.after(() => link.stop());
  const joining = link.joinExisting!();
  for (let i = 0; i < 40; i++) link.send({ type: 'input', id: ID, data: Buffer.alloc(32 * 1024, 'x') });
  link.send({ type: 'input', id: ID, data: Buffer.from('\r') });
  for (let i = 0; i < 1000; i++) {
    link.send({ type: 'resize', id: ID, cols: 80 + (i % 9), rows: 24 });
    link.send({ type: 'close', id: ID });
  }
  await joining;
  link.send({ type: 'input', id: ID, data: Buffer.from('after') });
  await until(() => got.includes('after'), 'typing goes on');
  assert.deepEqual(got.sort(), ['after', 'close', 'resize']);
});

test(
  'dropped input while NERV joins again tells every affected terminal once per join, with none of what was typed',
  posix,
  async (t) => {
    const ID2 = '00000000-0000-4000-8000-000000000002';
    const ID3 = '00000000-0000-4000-8000-000000000003';
    const ID4 = '00000000-0000-4000-8000-000000000004';
    let host!: FrameChannel;
    const { place, got } = await scripted(t, (channel) => {
      host = channel;
      channel.sendJson(HOST_KINDS.joined, {
        instance: 'one',
        terminals: [ID, ID2, ID3, ID4].map((id) => ({ id, open: true })),
      });
    });
    const heard: HostEvent[] = [];
    const logs: string[] = [];
    const link = createSocketHostLink({
      ...place,
      ensureRunning: async () => {},
      isAlive: async () => true,
      retryDelaysMs: [10],
      onLog: (line) => logs.push(line),
    })((e) => heard.push(e));
    t.after(() => link.stop());
    const lostIds = () => heard.flatMap((e) => (e.type === 'inputLost' ? e.ids : []));

    const joining = link.joinExisting!();
    await until(() => heard.some((e) => e.type === 'joined'), 'joined');
    const secret = 'invented-secret-paste-';
    const chunk = Buffer.from(secret.repeat(Math.ceil((150 * 1024) / secret.length)).slice(0, 150 * 1024));
    link.send({ type: 'resize', id: ID4, cols: 90, rows: 30 });
    link.send({ type: 'input', id: ID, data: chunk });
    assert.deepEqual(lostIds(), [], 'what fits says nothing');
    link.send({ type: 'input', id: ID2, data: chunk });
    link.send({ type: 'input', id: ID, data: Buffer.from('more') });
    link.send({ type: 'input', id: ID3, data: Buffer.from('late') });
    link.send({ type: 'input', id: ID3, data: Buffer.from('again') });
    link.send({ type: 'close', id: ID2 });
    assert.deepEqual(lostIds(), [ID, ID2, ID3], 'each terminal that lost input is told once, never the quiet one');
    host.sendJson(HOST_KINDS.ready, { instance: 'one' });
    await joining;
    link.send({ type: 'input', id: ID, data: Buffer.from('after') });
    await until(() => got.includes('after'), 'typing goes on');
    assert.deepEqual(got.sort(), ['after', 'close', 'resize']);

    // A second disconnect resets the per-join guard, so a new overflow tells the terminal once again.
    const beforeEvents = heard.length;
    host.destroy();
    await until(() => heard.slice(beforeEvents).some((e) => e.type === 'joined'), 'joined a second time');
    link.send({ type: 'input', id: ID, data: chunk });
    link.send({ type: 'input', id: ID, data: chunk });
    assert.deepEqual(lostIds(), [ID, ID2, ID3, ID], 'told once again on the second join');
    host.sendJson(HOST_KINDS.ready, { instance: 'one' });
    await until(() => heard.slice(beforeEvents).some((e) => e.type === 'ready'), 'ready a second time');
    assert.ok(!JSON.stringify({ heard, logs }).includes(secret), 'typed text never appears in an event or log');
  },
);

test('an opening fails when the host is lost in the middle of the join and does not come back', posix, async (t) => {
  let joins = 0;
  const { place } = await scripted(t, (channel) => {
    if (joins++) return channel.destroy();
    joined(channel);
    setTimeout(() => channel.destroy(), 50);
  });
  const heard: HostEvent[] = [];
  const link: HostLink = createSocketHostLink({
    ...place,
    ensureRunning: async () => {},
    isAlive: async () => true,
    retryDelaysMs: [20],
    startTimeoutMs: 300,
  })((e) => {
    heard.push(e);
    // As Terminals does with an opening that the host does not have yet.
    if (e.type === 'joined') link.send({ type: 'open', id: 'new', ...size });
  });
  t.after(() => link.stop());
  link.send({ type: 'open', id: 'new', ...size });
  await until(() => heard.some((e) => e.type === 'failed' && e.id === 'new'), 'the opening fails');
  assert.ok(
    heard.some((e) => e.type === 'disconnected'),
    'the terminals that were heard of are being joined again',
  );
  const before = joins;
  await until(() => joins > before, 'and it goes on trying for them');
});

test('notes that would make the list too long for a frame are refused, and the host lives', posix, async (t) => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'l')));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const place = { socketPath: join(home, 's'), secretPath: join(home, 'k') };
  const { spawned, loadPty } = fakeNodePty();
  const host = await startHostServer({ ...place, loadPty, hangUpMs: 10 });
  t.after(() => host.close());
  // Each such byte takes six in JSON.
  const note = '\u0001'.repeat(MAX_NOTE_BYTES);
  const failed: string[] = [];
  const { channel } = await connectChannel({
    ...place,
    secret: readSecret(place.secretPath),
    kinds: HOST_KIND_MODES,
  });
  t.after(() => channel.destroy());
  let listed: { terminals: unknown[] } | undefined;
  channel.listen(
    ({ kind, json }) => {
      if (kind === HOST_KINDS.failed) failed.push(String(json!.id));
      if (kind === BASE_KINDS.listed) listed = json as { terminals: unknown[] };
    },
    () => {},
  );
  channel.sendJson(HOST_KINDS.join, {});
  const id = (n: number) => ID.slice(0, -2) + String(n).padStart(2, '0');
  for (let n = 0; n < 24; n++) channel.sendJson(HOST_KINDS.open, { id: id(n), ...size, note });
  channel.sendJson(HOST_KINDS.open, { id: 'x'.repeat(5000), ...size });
  await until(() => spawned.length + failed.length === 25, 'each has its answer');
  assert.ok(failed.length > 0 && spawned.length > 0);
  channel.sendJson(BASE_KINDS.list, {});
  await until(() => listed !== undefined, 'the list');
  assert.equal(listed!.terminals.length, spawned.length);
  // The ordinary size: every terminal NERV allows, with full notes.
  for (const { pty } of spawned) pty.exit(0);
  for (let n = 0; n < 24; n++) channel.sendJson(BASE_KINDS.takeExit, { id: id(n) });
  const before = spawned.length;
  const plain = 'n'.repeat(MAX_NOTE_BYTES);
  for (let n = 0; n < 24; n++) await openAtHost(place, { id: id(n), cwd: home, note: plain });
  assert.equal(spawned.length - before, 24);
});
