// B-161-T03: push delivery and the daily update check join the repeat-failure tracker of the nightly backup: the
// second failure in a row tells the owner once, the next success once more, and the Health page's degraded list names
// each class failing now with its first failure time. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createECDH, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.ts';
import { AutoUpdateScheduler } from '../src/update-scheduler.ts';
import { failingNow, failingReasons, failureTracker, FAILURES_FILE } from '../src/failure-tracker.ts';
import { until } from './fixtures/delivery-fakes.ts';

test('B-161-T03: push delivery failing twice in a row tells the owner once; working again, once', async () => {
  const home = mkdtempSync(join(tmpdir(), 'nerv-push-failures-'));
  // F-249-T02: a failing push is info; this test counts each push, so it sends every level.
  writeFileSync(join(home, 'config.json'), JSON.stringify({ notices: { telegramLevel: 'all' } }));
  const store = new Store(':memory:', undefined, { home });
  const device = createECDH('prime256v1');
  device.generateKeys();
  let ok = false,
    pushed = 0;
  store.pushFetch = (async () => {
    pushed++;
    return new Response(null, { status: ok ? 201 : 503 });
  }) as typeof fetch;
  const messages = () => store.inboxPage(0, 20).items.map((i) => i.message);
  const failing = /^Push delivery to the phone failed twice in a row \(HTTP 503\)/;
  try {
    store.savePushSubscription({
      endpoint: 'https://push.example.test/device-1',
      p256dh: device.getPublicKey().toString('base64url'),
      auth: randomBytes(16).toString('base64url'),
    });
    store.addBrief('First invented note.');
    await until(() => pushed === 1);
    assert.deepEqual(messages(), ['First invented note.'], 'one failure only logs');
    store.addBrief('Second invented note.');
    await until(() => messages().some((m) => failing.test(m)));
    await until(() => pushed >= 3);
    store.addBrief('Third invented note.');
    await until(() => pushed >= 4);
    assert.equal(messages().filter((m) => failing.test(m)).length, 1, 'told once while it keeps failing');
    ok = true;
    store.addBrief('Fourth invented note.');
    await until(() => messages().includes('Push delivery to the phone works again.'));
    assert.deepEqual(failingNow(join(home, FAILURES_FILE)), []);
  } finally {
    store.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test('B-161-T03: the update check failing two days in a row tells the owner once; working again, once', async () => {
  const home = mkdtempSync(join(tmpdir(), 'nerv-update-failures-'));
  const notices: string[] = [];
  let fail = true;
  const scheduler = new AutoUpdateScheduler({
    readPolicy: () => ({ enabled: true, channels: ['main'], targets: ['NERV-01'] }),
    check: async () => {
      if (fail) throw new Error('network down');
      return {
        version: 1,
        channel: 'main',
        installedRevision: 'a'.repeat(40),
        runningRevision: 'a'.repeat(40),
        availableRevision: null,
        status: 'up-to-date',
        updateAvailable: false,
        restartRequired: false,
        checkedAt: '2030-01-16T19:00:00.000Z',
      };
    },
    evaluate: async () => {
      throw new Error('not reached');
    },
    newestGreen: async () => {
      throw new Error('not reached');
    },
    notify: (message) => void notices.push(message),
    settings: () => ({ timeZone: 'UTC', language: 'en', target: 'NERV-01' }),
    failures: failureTracker(join(home, FAILURES_FILE), (message) => notices.push(message)),
  });
  try {
    await assert.rejects(scheduler.tick(new Date('2030-01-15T20:00:00Z')), /network down/);
    await assert.rejects(scheduler.tick(new Date('2030-01-15T20:01:00Z')), /network down/);
    assert.deepEqual(notices, [], 'one day of failed checks only logs');
    await assert.rejects(scheduler.tick(new Date('2030-01-16T20:00:00Z')), /network down/);
    await assert.rejects(scheduler.tick(new Date('2030-01-16T20:01:00Z')), /network down/);
    assert.deepEqual(notices, [
      'The daily update check failed two days in a row (network down); NERV tries again in a minute.',
    ]);
    const [row] = failingNow(join(home, FAILURES_FILE));
    assert.equal(row?.label, 'The daily update check');
    assert.equal(row?.first, '2030-01-15T20:00:00.000Z', 'the first failure of the run');
    fail = false;
    await scheduler.tick(new Date('2030-01-16T20:02:00Z'));
    assert.equal(notices[1], 'The daily update check works again.');
    assert.deepEqual(failingNow(join(home, FAILURES_FILE)), []);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('B-544-T01: an update check notice the inbox could not take is written at the next pass, once', async () => {
  const home = mkdtempSync(join(tmpdir(), 'nerv-update-notice-'));
  const notices: string[] = [];
  let writes = 0;
  let fail: (e: Error) => void = () => {};
  const scheduler = new AutoUpdateScheduler({
    readPolicy: () => ({ enabled: true, channels: ['main'], targets: ['NERV-01'] }),
    check: async () => {
      throw new Error('network down');
    },
    evaluate: async () => {
      throw new Error('not reached');
    },
    newestGreen: async () => {
      throw new Error('not reached');
    },
    notify: (message) => void notices.push(message),
    settings: () => ({ timeZone: 'UTC', language: 'en', target: 'NERV-01' }),
    // The first write is still going when the next passes run, then fails.
    failures: failureTracker(join(home, FAILURES_FILE), (message) =>
      ++writes === 1 ? new Promise<void>((_, reject) => (fail = reject)) : void notices.push(message),
    ),
  });
  const settled = () => new Promise<void>((done) => setImmediate(done));
  try {
    await assert.rejects(scheduler.tick(new Date('2030-01-15T20:00:00Z')), /network down/);
    await assert.rejects(scheduler.tick(new Date('2030-01-16T20:00:00Z')), /network down/);
    await assert.rejects(scheduler.tick(new Date('2030-01-16T20:01:00Z')), /network down/);
    assert.equal(writes, 1, 'a write still going is not sent again');
    fail(new Error('inbox is down'));
    await settled();
    await assert.rejects(scheduler.tick(new Date('2030-01-16T20:02:00Z')), /network down/);
    assert.equal(writes, 2, 'the next pass writes it');
    for (const minute of ['03', '04', '05'])
      await assert.rejects(scheduler.tick(new Date(`2030-01-16T20:${minute}:00Z`)), /network down/);
    assert.equal(writes, 2, 'written: no later pass repeats it');
    assert.deepEqual(notices, [
      'The daily update check failed two days in a row (network down); NERV tries again in a minute.',
    ]);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('B-161-T03: the Health page and doctor name each class failing now with its first failure time', () => {
  const home = mkdtempSync(join(tmpdir(), 'nerv-failing-now-'));
  const file = join(home, FAILURES_FILE);
  const t = failureTracker(file, () => {});
  try {
    t.failed('push', 'delivery-1', 'Push delivery to the phone', 'HTTP 503', {
      inARow: 'twice in a row',
      next: 'Telegram delivers meanwhile.',
      at: new Date('2030-01-15T08:30:00Z'),
    });
    assert.deepEqual(failingReasons(file, 'Europe/Rome'), [], 'one failure is not a row');
    t.failed('push', 'delivery-2', 'Push delivery to the phone', 'HTTP 503');
    assert.deepEqual(failingReasons(file, 'Europe/Rome', new Date('2030-01-15T12:00:00Z')), [
      'Push delivery to the phone failing since 15 Jan 09:30 (2 times in a row).',
    ]);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
