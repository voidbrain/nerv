// F-138-T02: an auth failure per credential kind (Telegram 401, cloud 401, a rejected Web Push JWT, Gmail
// invalid_grant) is recorded and tells the owner once per streak; a later success ends the streak. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createECDH, randomBytes } from 'node:crypto';
import { createServer, type ServerResponse } from 'node:http';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AUTH_FAILURES_FILE, authFailures } from '../src/auth-failures.ts';
import { TelegramApi } from '../src/telegram.ts';
import { GmailTokenSource } from '../src/gmail-auth.ts';
import { completeAnthropicCompatible } from '../src/engine-provider.ts';
import { ModelError } from '../src/model.ts';
import { ProcessClient } from '../src/process-client.ts';
import { Store } from '../src/store.ts';
import { until } from './fixtures/delivery-fakes.ts';

const TOKEN = '123456789:invented-bot-token-AAAAAAAAAAAAAAAAAAA';
const home = () => mkdtempSync(join(tmpdir(), 'nerv-auth-failures-'));
const json = (res: ServerResponse, status: number, value: unknown) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(value));
};
const listen = async (handler: (res: ServerResponse) => void) => {
  const server = createServer((_req, res) => handler(res));
  await new Promise<void>((d) => server.listen(0, '127.0.0.1', d));
  return { server, url: `http://127.0.0.1:${(server.address() as { port: number }).port}` };
};

test('F-138-T02: a Telegram 401 tells the owner once per streak, never the token', async () => {
  const dir = home();
  const notices: string[] = [];
  let refused = true;
  let now = Date.parse('2026-12-14T10:00:00.000Z');
  const { server, url } = await listen((res) =>
    refused
      ? json(res, 401, { ok: false, error_code: 401, description: 'Unauthorized' })
      : json(res, 200, { ok: true, result: {} }),
  );
  const api = new TelegramApi(
    TOKEN,
    url,
    authFailures(
      join(dir, AUTH_FAILURES_FILE),
      (m) => notices.push(m),
      () => now,
    ),
  );
  try {
    await assert.rejects(api.call('getMe', {}));
    await assert.rejects(api.call('getMe', {}));
    assert.equal(notices.length, 1, 'once while it keeps failing');
    assert.match(
      notices[0]!,
      /Telegram bot token was refused \(HTTP 401 Unauthorized\).*nerv credentials rotate telegram/,
    );
    assert.ok(!notices[0]!.includes(TOKEN));
    // Windows keeps no POSIX file modes (as test/device-pairing.test.ts).
    if (process.platform !== 'win32')
      assert.equal(statSync(join(dir, AUTH_FAILURES_FILE)).mode & 0o077, 0, 'private file');
    assert.ok(!readFileSync(join(dir, AUTH_FAILURES_FILE), 'utf8').includes('invented-bot-token'));
    refused = false;
    await api.call('getMe', {});
    refused = true;
    // Review of F-138-T02 (deliberate): a new streak tells again, but not within the hour of the last notice.
    await assert.rejects(api.call('getMe', {}));
    assert.equal(notices.length, 1, 'no second notice within the hour');
    refused = false;
    await api.call('getMe', {});
    refused = true;
    now += 60 * 60_000;
    await assert.rejects(api.call('getMe', {}));
    assert.equal(notices.length, 2, 'a success ends the streak; the next failure an hour on tells again');
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('F-138-T02: a cloud 401 is a refused credential, and the brain tells the service once per streak', async () => {
  const { server, url } = await listen((res) =>
    json(res, 401, { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }),
  );
  try {
    const error = await completeAnthropicCompatible(
      { prompt: 'x', privacy: 'any' },
      { model: 'claude-opus-5-5', baseUrl: url },
      'sk-invented-key-000000000000',
      { timeoutMs: 5000 },
    ).catch((e: unknown) => e);
    assert.ok(error instanceof ModelError);
    assert.equal(error.credentialRefused, true);
  } finally {
    server.close();
  }
  // The join: the brain's report crosses the process boundary into the service's tracker.
  const dir = home();
  const notices: string[] = [];
  const auth = authFailures(join(dir, AUTH_FAILURES_FILE), (m) => notices.push(m));
  const brain = new ProcessClient(new URL('./fixtures/auth-brain.mjs', import.meta.url), [], 'brain');
  const seen: boolean[] = [];
  brain.onCloudKey = (ok) => {
    seen.push(ok);
    if (ok) auth.succeeded('cloud');
    else auth.failed('cloud', 'HTTP 401');
  };
  try {
    await until(() => seen.length === 4);
    assert.deepEqual(seen, [false, false, true, false], 'only the cloud reports count');
    // Review of F-138-T02 (deliberate): the second streak falls within the hour of the first notice.
    assert.equal(notices.length, 1);
    assert.match(notices[0]!, /cloud API key was refused \(HTTP 401\).*nerv credentials rotate cloud/);
  } finally {
    await brain.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('F-138-T02: a push service rejecting the Web Push JWT tells the owner once, through the inbox', async () => {
  const dir = home();
  const store = new Store(':memory:', undefined, { home: dir });
  const device = createECDH('prime256v1');
  device.generateKeys();
  let pushed = 0;
  store.pushFetch = (async () => {
    pushed++;
    return new Response(JSON.stringify({ reason: 'BadJwtToken' }), { status: 403 });
  }) as typeof fetch;
  const refused = () =>
    store
      .inboxPage(0, 20)
      .items.map((i) => i.message)
      .filter((m) => /Web Push key was refused \(HTTP 403 BadJwtToken\)/.test(m));
  try {
    store.savePushSubscription({
      endpoint: 'https://push.example.test/device-1',
      p256dh: device.getPublicKey().toString('base64url'),
      auth: randomBytes(16).toString('base64url'),
    });
    store.addBrief('First invented note.');
    await until(() => refused().length === 1);
    await until(() => pushed >= 2);
    store.addBrief('Second invented note.');
    await until(() => pushed >= 3);
    assert.equal(refused().length, 1, 'once per streak');
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('F-138-T02: Gmail invalid_grant tells the owner once, naming the reconnect command', async () => {
  const dir = home();
  const notices: string[] = [];
  let revoked = true;
  let now = Date.parse('2026-12-14T10:00:00.000Z');
  const fetchFn = (async () =>
    revoked
      ? new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 })
      : new Response(JSON.stringify({ access_token: 'invented-access', expires_in: 1 }), {
          status: 200,
        })) as typeof fetch;
  const source = new GmailTokenSource(
    () => ({
      version: 1,
      connected: '2026-12-01T00:00:00.000Z',
      clientId: 'invented-client',
      clientSecret: 'invented-secret',
      refreshToken: 'invented-refresh',
      scopes: ['https://www.googleapis.com/auth/gmail.readonly'],
    }),
    fetchFn,
    () => now,
    authFailures(
      join(dir, AUTH_FAILURES_FILE),
      (m) => notices.push(m),
      () => now,
    ),
  );
  try {
    await assert.rejects(source.accessToken(), /revoked or has expired/);
    await assert.rejects(source.accessToken());
    assert.deepEqual(notices, ['The Gmail connection was refused (invalid_grant). Replace it: nerv gmail connect.']);
    revoked = false;
    await source.accessToken();
    revoked = true;
    now += 60 * 60_000; // past the cached token and the hour since the last notice
    await assert.rejects(source.accessToken());
    assert.equal(notices.length, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('F-138-T02 review: one stale device refused while another accepts is no auth failure, and never loops', async () => {
  const dir = home();
  const store = new Store(':memory:', undefined, { home: dir });
  let pushed = 0;
  store.pushFetch = (async (url: string | URL | Request) => {
    pushed++;
    return String(url).endsWith('/stale')
      ? new Response(JSON.stringify({ reason: 'BadJwtToken' }), { status: 403 })
      : new Response(null, { status: 201 });
  }) as typeof fetch;
  const messages = () => store.inboxPage(0, 20).items.map((i) => i.message);
  try {
    for (const name of ['stale', 'fresh']) {
      const device = createECDH('prime256v1');
      device.generateKeys();
      store.savePushSubscription({
        endpoint: `https://push.example.test/${name}`,
        p256dh: device.getPublicKey().toString('base64url'),
        auth: randomBytes(16).toString('base64url'),
      });
    }
    store.addBrief('First invented note.');
    await until(() => pushed >= 2);
    store.addBrief('Second invented note.');
    await until(() => pushed >= 4);
    await new Promise((d) => setTimeout(d, 300));
    assert.equal(pushed, 4, 'no notice-driven push loop');
    assert.ok(!messages().some((m) => /Web Push key was refused/.test(m)));
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('F-138-T02 review: a 403 without a JWT reason is not the key refused', async () => {
  const dir = home();
  const store = new Store(':memory:', undefined, { home: dir });
  let pushed = 0;
  store.pushFetch = (async () => {
    pushed++;
    return new Response('the key does not match this subscription', { status: 403 });
  }) as typeof fetch;
  try {
    const device = createECDH('prime256v1');
    device.generateKeys();
    store.savePushSubscription({
      endpoint: 'https://push.example.test/device-1',
      p256dh: device.getPublicKey().toString('base64url'),
      auth: randomBytes(16).toString('base64url'),
    });
    store.addBrief('First invented note.');
    await until(() => pushed >= 1);
    await new Promise((d) => setTimeout(d, 100));
    assert.ok(!store.inboxPage(0, 20).items.some((i) => /Web Push key was refused/.test(i.message)));
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('F-138-T02 review: a flapping credential tells the owner at most once an hour', () => {
  const dir = home();
  const notices: string[] = [];
  let now = Date.parse('2026-12-14T10:00:00.000Z');
  const auth = authFailures(
    join(dir, AUTH_FAILURES_FILE),
    (m) => notices.push(m),
    () => now,
  );
  try {
    for (let i = 0; i < 5; i++) {
      auth.failed('telegram', 'HTTP 401');
      auth.succeeded('telegram');
    }
    assert.equal(notices.length, 1);
    now += 60 * 60_000;
    auth.failed('telegram', 'HTTP 401');
    assert.equal(notices.length, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('F-138-T03: doctor names each failing credential and when it last failed, never the value or the reason', () => {
  const dir = home();
  const store = new Store(':memory:', undefined, { home: dir });
  try {
    const failures = authFailures(
      join(dir, AUTH_FAILURES_FILE),
      () => {},
      () => Date.parse('2026-12-14T10:00:00.000Z'),
    );
    failures.failed('telegram', 'HTTP 401 Unauthorized');
    failures.failed('gmail', 'invalid_grant');
    failures.succeeded('gmail');
    const doctor = store.doctor() as { credentialFailures?: Record<string, unknown> };
    assert.deepEqual(doctor.credentialFailures, {
      telegram: { failing: true, last: '2026-12-14T10:00:00.000Z' },
      gmail: { failing: false, last: '2026-12-14T10:00:00.000Z' },
    });
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
