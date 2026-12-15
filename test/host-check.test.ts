// B-287-T01: which Host names the API listener serves (loopback, IP literals, the configured and tailnet names), and
// how often Tailscale is asked. Neutral invented names.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { servedHostNames, servesHost } from '../src/host-check.ts';

test('B-287-T01: servesHost accepts loopback, IP literals and the served names only', () => {
  const names = ['nerv-01.tail0000.ts.net', 'nerv-01'];
  for (const host of [
    '127.0.0.1:4318',
    'localhost:4318',
    'LOCALHOST',
    'localhost.:4318',
    '[::1]:4318',
    '100.64.0.2',
    'nerv-01.tail0000.ts.net',
    'NERV-01.tail0000.ts.net:8443',
    'nerv-01:4318',
  ])
    assert.equal(servesHost(host, names), true, host);
  for (const host of [
    undefined,
    '',
    'evil.example.test',
    'evil.example.test:4318',
    'localhost.evil.example.test',
    'nerv-01.tail0000.ts.net.evil.example.test',
    'user@localhost',
    'localhost/x',
    'localhost:99999',
  ])
    assert.equal(servesHost(host, names), false, String(host));
});

test('B-287-T01: servedHostNames joins the configured name and the tailnet name, and asks Tailscale once a minute', async () => {
  let now = 0;
  let asked = 0;
  const names = servedHostNames({
    configured: () => 'https://phone.example.test:8443/',
    tailnet: async () => {
      asked++;
      return 'https://nerv-01.tail0000.ts.net:8443';
    },
    clock: () => now,
  });
  assert.deepEqual((await names()).sort(), ['nerv-01', 'nerv-01.tail0000.ts.net', 'phone.example.test']);
  await names();
  assert.equal(asked, 1);
  now = 60_000;
  await names();
  assert.equal(asked, 2);
  const none = servedHostNames({
    configured: () => {
      throw new Error('unreadable config');
    },
    tailnet: async () => {
      throw new Error('no tailscale');
    },
  });
  assert.deepEqual(await none(), []);
});
