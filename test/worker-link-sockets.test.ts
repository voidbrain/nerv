// B-527: an upgrade socket has no error listener until ws takes it; a client reset must not end the process.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { createServer } from 'node:http';
import { connect } from 'node:net';
import type { AddressInfo } from 'node:net';
import { WorkerLink } from '../src/worker-link.ts';
import { attachRpcSocket } from '../src/socket.ts';
import { closeServer } from './fixtures/teardown.ts';
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
/** Sends an upgrade request, then resets the connection after `afterMs`; returns the uncaught errors seen meanwhile. */
async function resetClient(attach: (server: ReturnType<typeof createServer>) => void, path: string, afterMs: number) {
  const uncaught: Error[] = [];
  const onUncaught = (e: Error) => uncaught.push(e);
  process.on('uncaughtException', onUncaught);
  const server = createServer();
  attach(server);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  try {
    const client = connect((server.address() as AddressInfo).port, '127.0.0.1');
    client.on('error', () => {});
    await new Promise<void>((done) => client.once('connect', done));
    client.write(
      `GET ${path} HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n` +
        'Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n',
    );
    await wait(afterMs);
    client.resetAndDestroy();
    await wait(400);
  } finally {
    process.off('uncaughtException', onUncaught);
    await closeServer(server);
  }
  return uncaught;
}
test('B-527: a reset while the worker link checks the upgrade leaves the server running', async () => {
  const link = new WorkerLink({
    id: 'NERV-01',
    key: generateKeyPairSync('ed25519').privateKey,
    registry: {
      bases: async () => {
        await wait(200);
        return [];
      },
      main: async () => 'NERV-01',
    } as never,
    adapter: {} as never,
    address: (v) => v,
  });
  try {
    link.start();
    assert.deepEqual(await resetClient((s) => link.attach(s), '/kaji/worker', 50), []);
  } finally {
    await link.stop();
  }
});
test('B-527: a reset while the worker link refuses an upgrade leaves the server running', async () => {
  const link = new WorkerLink({
    id: 'NERV-01',
    key: generateKeyPairSync('ed25519').privateKey,
    registry: { bases: async () => [], main: async () => 'NERV-01' } as never,
    adapter: {} as never,
    address: (v) => v,
  });
  try {
    link.start();
    assert.deepEqual(await resetClient((s) => link.attach(s), '/wrong', 0), []);
  } finally {
    await link.stop();
  }
});
test('B-527: a reset while the RPC socket refuses an upgrade leaves the server running', async () => {
  assert.deepEqual(await resetClient((s) => attachRpcSocket(s, {} as never, 'secret', {}), '/rpc', 0), []);
});
