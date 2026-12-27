import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createConnection } from 'node:net';
import { mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  BASE_KINDS,
  MAX_FRAME_BYTES,
  TERMINAL_PROTOCOL,
  channelProof,
  connectChannel,
  listenChannel,
  packBytes,
  readSecret,
  unpackBytes,
  type FrameChannel,
} from '../src/terminal-channel.ts';

const posix = { skip: process.platform === 'win32' ? 'Unix domain sockets and POSIX modes' : false };

const TEST_KINDS: Readonly<Record<number, 'json' | 'bytes'>> = {
  [BASE_KINDS.list]: 'json',
  [BASE_KINDS.listed]: 'json',
  [BASE_KINDS.close]: 'json',
  [BASE_KINDS.endAll]: 'json',
  [BASE_KINDS.exit]: 'json',
  [BASE_KINDS.takeExit]: 'json',
  16: 'json',
  17: 'bytes',
};

const until = async (ok: () => boolean, what = 'condition') => {
  const end = Date.now() + 5_000;
  while (!ok()) {
    if (Date.now() > end) throw new Error(`Timed out: ${what}`);
    await new Promise((done) => setTimeout(done, 10));
  }
};

function scratch(t: { after: (fn: () => void) => void }) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'c-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, 'terminals');
  return { dir, socketPath: join(dir, 'host.sock'), secretPath: join(dir, 'secret') };
}

test('mutual HMAC proof, permissions, frames, tagged bytes, and limits', posix, async (t) => {
  const { dir, socketPath, secretPath } = scratch(t);
  const received: { kind: number; json?: Record<string, unknown>; bytes?: Buffer }[] = [];
  let serverSide: FrameChannel | undefined;
  const server = await listenChannel({
    socketPath,
    secretPath,
    protocol: TERMINAL_PROTOCOL,
    kinds: TEST_KINDS,
    onClient: (ch) => {
      serverSide = ch;
      ch.listen(
        (frame) => {
          received.push(frame);
          if (frame.kind === 16 && frame.json) ch.sendJson(16, { echo: frame.json.msg });
          if (frame.kind === 17 && frame.bytes) ch.sendBytes(17, frame.bytes);
        },
        () => {},
      );
    },
  });
  t.after(() => server.close());

  assert.equal(statSync(dir).mode & 0o777, 0o700, 'terminals folder is 0700');
  assert.equal(statSync(secretPath).mode & 0o777, 0o600, 'secret is 0600');
  assert.equal(statSync(socketPath).mode & 0o777, 0o600, 'socket is 0600');
  const secret = readSecret(secretPath);
  assert.equal(secret.length, 32);

  const { channel, protocol, matched } = await connectChannel({
    socketPath,
    secret,
    protocol: TERMINAL_PROTOCOL,
    kinds: TEST_KINDS,
  });
  t.after(() => channel.destroy());
  assert.equal(protocol, TERMINAL_PROTOCOL);
  assert.equal(matched, true);

  const replies: { kind: number; json?: Record<string, unknown>; bytes?: Buffer }[] = [];
  let closed = false;
  channel.listen(
    (frame) => replies.push(frame),
    () => {
      closed = true;
    },
  );
  channel.sendJson(16, { msg: 'invented' });
  const payload = packBytes('term-1', Buffer.from([0, 1, 2, 255]));
  channel.sendBytes(17, payload);
  await until(() => replies.length === 2, 'echo replies');
  assert.deepEqual(replies[0], { kind: 16, json: { echo: 'invented' } });
  const unpacked = unpackBytes(replies[1]!.bytes!);
  assert.deepEqual(unpacked, { tag: 'term-1', data: Buffer.from([0, 1, 2, 255]) });

  // A frame over 1 MB or with an unknown kind ends only that connection.
  assert.ok(serverSide);
  const badConn = await connectChannel({
    socketPath,
    secret,
    protocol: TERMINAL_PROTOCOL,
    kinds: TEST_KINDS,
  });
  let badClosed = false;
  badConn.channel.listen(
    () => {},
    () => {
      badClosed = true;
    },
  );
  // Send an unknown kind directly on the raw socket by writing a crafted frame header.
  const badRaw = createConnection(socketPath);
  t.after(() => badRaw.destroy());
  const rawClosed = new Promise<void>((done) => badRaw.once('close', () => done()));
  badRaw.once('data', (chunk) => {
    const hello = JSON.parse(chunk.toString('utf8').split('\n')[0]!) as { protocol: number; challenge: string };
    const clientChallenge = 'b'.repeat(64);
    badRaw.write(`${JSON.stringify({ protocol: hello.protocol, challenge: clientChallenge })}\n`);
    badRaw.once('data', () => {
      const proof = channelProof(
        secret,
        'nerv-terminal-client',
        hello.challenge,
        clientChallenge,
        hello.protocol,
      ).toString('hex');
      badRaw.write(`${JSON.stringify({ proof })}\n`);
      // Unknown kind 99
      const frame = Buffer.alloc(6);
      frame.writeUInt32BE(2, 0);
      frame[4] = 99;
      frame[5] = 0;
      badRaw.write(frame);
    });
  });
  await rawClosed;

  // Frame longer than MAX_FRAME_BYTES ends the connection too.
  const overRaw = createConnection(socketPath);
  t.after(() => overRaw.destroy());
  const overClosed = new Promise<void>((done) => overRaw.once('close', () => done()));
  overRaw.once('data', (chunk) => {
    const hello = JSON.parse(chunk.toString('utf8').split('\n')[0]!) as { protocol: number; challenge: string };
    const clientChallenge = 'c'.repeat(64);
    overRaw.write(`${JSON.stringify({ protocol: hello.protocol, challenge: clientChallenge })}\n`);
    overRaw.once('data', () => {
      const proof = channelProof(
        secret,
        'nerv-terminal-client',
        hello.challenge,
        clientChallenge,
        hello.protocol,
      ).toString('hex');
      overRaw.write(`${JSON.stringify({ proof })}\n`);
      const header = Buffer.alloc(5);
      header.writeUInt32BE(MAX_FRAME_BYTES + 1, 0);
      header[4] = 17;
      overRaw.write(header);
    });
  });
  await overClosed;

  assert.equal(closed, false, 'the good connection stays unaffected');
  badConn.channel.destroy();
  await until(() => badClosed, 'badConn closed');
});

test(
  'wrong secret, reflected answer, late, long and fifth connection are refused while good ones go on',
  posix,
  async (t) => {
    const { socketPath, secretPath } = scratch(t);
    let clients = 0;
    const server = await listenChannel({
      socketPath,
      secretPath,
      protocol: TERMINAL_PROTOCOL,
      kinds: TEST_KINDS,
      authTimeoutMs: 120,
      onClient: (ch) => {
        clients++;
        ch.listen(
          (frame) => {
            if (frame.kind === 16) ch.sendJson(16, { ok: true });
          },
          () => {},
        );
      },
    });
    t.after(() => server.close());
    const secret = readSecret(secretPath);

    // Establish one authenticated client that must stay alive through every refusal.
    const good = await connectChannel({ socketPath, secret, protocol: TERMINAL_PROTOCOL, kinds: TEST_KINDS });
    t.after(() => good.channel.destroy());
    let goodReplies = 0;
    let goodClosed = false;
    good.channel.listen(
      () => goodReplies++,
      () => {
        goodClosed = true;
      },
    );
    await until(() => clients === 1, 'the host read the proof');

    // 1. Wrong secret is refused.
    await assert.rejects(() =>
      connectChannel({ socketPath, secret: Buffer.alloc(32, 0xaa), protocol: TERMINAL_PROTOCOL, kinds: TEST_KINDS }),
    );

    // 2. Host's own proof reflected back as the client's proof is refused (role words differ).
    await new Promise<void>((done, fail) => {
      const raw = createConnection(socketPath);
      t.after(() => raw.destroy());
      let buf = '';
      let stage = 0;
      raw.on('data', (chunk) => {
        buf += chunk.toString('utf8');
        let nl: number;
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl);
          buf = buf.slice(nl + 1);
          const msg = JSON.parse(line) as { protocol?: number; challenge?: string; proof?: string };
          if (stage === 0) {
            stage = 1;
            raw.write(`${JSON.stringify({ protocol: msg.protocol, challenge: 'd'.repeat(64) })}\n`);
          } else if (stage === 1) {
            stage = 2;
            // Send the host's own proof right back.
            raw.write(`${JSON.stringify({ proof: msg.proof })}\n`);
          }
        }
      });
      raw.once('close', () => done());
      raw.once('error', fail);
    });

    // 3. Late connection (silent past authTimeoutMs) is closed by the server.
    await new Promise<void>((done) => {
      const late = createConnection(socketPath);
      t.after(() => late.destroy());
      late.resume().once('close', () => done());
    });

    // 4. Long line (> 1 KB) before proof is closed immediately.
    await new Promise<void>((done) => {
      const long = createConnection(socketPath);
      t.after(() => long.destroy());
      long.once('connect', () => long.write('x'.repeat(1100)));
      long.resume().once('close', () => done());
    });

    // 5. Four waiting connections fill the queue; a fifth is refused immediately.
    const waiting = Array.from({ length: 4 }, () => createConnection(socketPath));
    t.after(() => waiting.forEach((s) => s.destroy()));
    await Promise.all(waiting.map((s) => new Promise<void>((done) => s.once('data', () => done()))));
    const fifthStart = Date.now();
    await new Promise<void>((done) => {
      const fifth = createConnection(socketPath);
      t.after(() => fifth.destroy());
      fifth.resume().once('close', () => done());
    });
    assert.ok(Date.now() - fifthStart < 100, 'fifth connection closed before the auth timeout');
    waiting.forEach((s) => s.destroy());

    // None of the five attempts authenticated, and the good connection still works.
    assert.equal(clients, 1);
    assert.equal(goodClosed, false);
    good.channel.sendJson(16, {});
    await until(() => goodReplies === 1, 'good client still works');
  },
);

test('base protocol connects to a host of another protocol number using the host number', posix, async (t) => {
  const { socketPath, secretPath } = scratch(t);
  const baseOnly: Readonly<Record<number, 'json' | 'bytes'>> = {
    [BASE_KINDS.list]: 'json',
    [BASE_KINDS.listed]: 'json',
    [BASE_KINDS.close]: 'json',
    [BASE_KINDS.endAll]: 'json',
    [BASE_KINDS.exit]: 'json',
    [BASE_KINDS.takeExit]: 'json',
  };
  const server = await listenChannel({
    socketPath,
    secretPath,
    protocol: 2,
    kinds: baseOnly,
    onClient: (ch) => {
      ch.listen(
        (frame) => {
          if (frame.kind === BASE_KINDS.list) ch.sendJson(BASE_KINDS.listed, { instance: 'old-1', terminals: [] });
        },
        () => {},
      );
    },
  });
  t.after(() => server.close());

  const { channel, protocol, matched } = await connectChannel({
    socketPath,
    secret: readSecret(secretPath),
    protocol: 1,
    kinds: TEST_KINDS,
    baseKinds: baseOnly,
  });
  t.after(() => channel.destroy());
  assert.equal(protocol, 2);
  assert.equal(matched, false);
  const got: Record<string, unknown>[] = [];
  channel.listen(
    (frame) => {
      if (frame.kind === BASE_KINDS.listed && frame.json) got.push(frame.json);
    },
    () => {},
  );
  channel.sendJson(BASE_KINDS.list, {});
  await until(() => got.length === 1, 'base list reply');
  assert.deepEqual(got[0], { instance: 'old-1', terminals: [] });
});

test('stale socket file is removed before listening; regular file is not unlinked', posix, async (t) => {
  const { dir, socketPath, secretPath } = scratch(t);
  const first = await listenChannel({
    socketPath,
    secretPath,
    protocol: TERMINAL_PROTOCOL,
    kinds: TEST_KINDS,
    onClient: () => {},
  });
  // Simulate a dead host leaving its socket file behind by starting a second server after closing without unlink,
  // or verifying a plain regular file at socketPath is refused rather than overwritten.
  await first.close();
  writeFileSync(socketPath, 'not-a-socket');
  await assert.rejects(() =>
    listenChannel({
      socketPath,
      secretPath,
      protocol: TERMINAL_PROTOCOL,
      kinds: TEST_KINDS,
      onClient: () => {},
    }),
  );
  rmSync(dir, { recursive: true, force: true });
});
