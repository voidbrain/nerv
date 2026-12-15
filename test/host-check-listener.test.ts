// B-287-T01: the API listener refuses a Host it does not serve before routing (a DNS-rebinding page cannot reach the
// unauthenticated routes), and serves loopback, IP literals and its own names. Neutral invented names.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { connect } from 'node:net';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';

const send = (port: number, method: string, path: string, headers: Record<string, string>, body = '') =>
  new Promise<number>((done, fail) => {
    const r = request({ host: '127.0.0.1', port, method, path, headers }, (res) => {
      res.resume();
      res.on('end', () => done(res.statusCode ?? 0));
    });
    r.on('error', fail);
    r.end(body);
  });

test('B-287-T01: the listener refuses a foreign Host before routing, and serves its own names', async () => {
  const store = new Store(':memory:');
  const token = 'h'.repeat(32);
  const server = makeServer(store, token, { hostNames: async () => ['nerv-01.tail0000.ts.net'] });
  await new Promise<void>((d) => server.listen(0, '127.0.0.1', d));
  const port = (server.address() as { port: number }).port;
  const json = { 'content-type': 'application/json' };
  try {
    // A rebinding page spends no pairing attempt and reads no page.
    for (const path of ['/api/device/pair', '/api/session/exchange', '/api/push/opened'])
      assert.equal(await send(port, 'POST', path, { ...json, host: 'evil.example.test' }, '{"code":"x"}'), 421, path);
    assert.equal(await send(port, 'GET', '/api/doctor', { host: `evil.example.test:${port}` }), 421);
    // Loopback, the tailnet name and an IP literal reach routing (401: no token).
    for (const host of [`127.0.0.1:${port}`, `localhost:${port}`, 'nerv-01.tail0000.ts.net', '100.64.0.2'])
      assert.equal(await send(port, 'GET', '/api/doctor', { host }), 401, host);
    // A request with no Host header at all is refused too.
    const raw = await new Promise<string>((done, fail) => {
      const s = connect(port, '127.0.0.1', () => s.write('GET /api/doctor HTTP/1.0\r\n\r\n'));
      let text = '';
      s.on('data', (c) => (text += c));
      s.on('end', () => done(text));
      s.on('error', fail);
    });
    assert.match(raw, /^HTTP\/1\.[01] 421/);
  } finally {
    await new Promise<void>((d) => server.close(() => d()));
    store.close();
  }
});
