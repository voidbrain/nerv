// F-130-T30: the Kaji line's rows and words on the workspace, as the old dashboard showed them. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { basesView, basesWords, telegramApiState } from '../src/bases-view.ts';

const NOW = Date.parse('2026-12-09T03:00:00.000Z');
const WHEN = { now: NOW, timeZone: 'Europe/Rome' };
const ago = (s: number) => new Date(NOW - s * 1000).toISOString();
const BASES = [
  {
    baseId: 'NERV-01',
    name: 'Alpha',
    address: '192.0.2.1',
    fingerprint: 'abcdef0123456789',
    status: 'enrolled',
    self: true,
    online: true,
    main: true,
    lastSeen: null,
    health: { state: 'ok', reasons: [] },
    channelFresh: true,
    channel: {
      mode: 'local',
      checkedAt: ago(30),
      api: { state: 'responding', at: ago(20) },
      lastDelivery: { route: 'local', result: 'accepted', at: ago(60) },
    },
  },
  {
    baseId: 'NERV-02',
    name: 'Beta',
    address: '192.0.2.2',
    fingerprint: '9876543210fedcba',
    status: 'enrolled',
    self: false,
    online: true,
    main: false,
    lastSeen: ago(12),
    health: { state: 'degraded', reasons: ['disk nearly full'] },
    channelFresh: false,
    channel: { mode: 'via-main', destination: 'NERV-01', checkedAt: ago(4000) },
  },
  {
    baseId: 'NERV-03',
    name: 'Gamma',
    address: '192.0.2.3',
    fingerprint: '1111222233334444',
    status: 'enrolled',
    self: false,
    online: true,
    main: false,
    lastSeen: ago(600),
    health: null,
    channel: null,
  },
  { baseId: 'NERV-04', name: 'Old', address: '192.0.2.4', fingerprint: 'ffff', status: 'revoked', online: false },
];

test('each enrolled base: state, MAIN, where and when, health notes; revoked ones apart', () => {
  const v = basesView(BASES, 'en', WHEN);
  assert.equal(v.online, '3/3 online');
  assert.deepEqual(v.midori, { text: 'Midori live', tone: 'ok' });
  assert.deepEqual(
    v.rows.map((r) => [r.title, r.tone, r.main, r.where, r.notes]),
    [
      ['NERV-01 · Alpha', 'ok', true, 'this machine · key abcdef012 · local', []],
      ['NERV-02 · Beta', 'warn', false, '192.0.2.2 · key 987654321 · seen 12 s ago', ['▲ disk nearly full']],
      [
        'NERV-03 · Gamma',
        'ok',
        false,
        '192.0.2.3 · key 111122223 · last seen 10 min ago',
        ['health not reported (that base runs an older version)'],
      ],
    ],
  );
  assert.deepEqual(
    v.revoked.map((r) => [r.title, r.tone, r.telegram]),
    [['NERV-04 · Old', 'muted', []]],
  );
  assert.equal(basesView([], 'en', WHEN).empty, true);
  assert.equal(basesView(BASES, 'it', WHEN).online, '3/3 in linea');
});

test('the Telegram lines: route, Midori API, route check, last send', () => {
  const [alpha, beta, gamma] = basesView(BASES, 'en', WHEN).rows;
  assert.deepEqual(
    alpha!.telegram.map((l) => l.text),
    [
      'Telegram · local channel',
      'Midori API · responding · checked 9 Dec 03:59',
      'Route checked 9 Dec 03:59',
      'Last send accepted via local bot · 9 Dec 03:59 (phone receipt unknown)',
    ],
  );
  assert.equal(alpha!.telegram[1]!.tone, 'ok');
  assert.deepEqual(beta!.telegram.map((l) => l.text).slice(0, 3), [
    'Telegram · unknown · last reported via main · main Alpha',
    'Midori API · unknown',
    'Route checked 9 Dec 02:53 · stale or offline',
  ]);
  assert.deepEqual(gamma!.telegram, [{ text: 'Telegram · state not reported' }]);
});

test('Midori API state counts only a fresh, recent report; via-main standby when not polling', () => {
  const base = { online: true, channelFresh: true, channel: { mode: 'local', api: { state: 'failed', at: ago(30) } } };
  assert.equal(telegramApiState(base, NOW), 'failed');
  assert.equal(
    telegramApiState({ ...base, channel: { ...base.channel, api: { state: 'failed', at: ago(120) } } }, NOW),
    'unknown',
  );
  assert.equal(telegramApiState({ ...base, channel: { mode: 'via-main', polling: false } }, NOW), 'standby');
  assert.equal(telegramApiState({ ...base, online: false }, NOW), 'unknown');
  assert.equal(basesWords('en', true).title, 'NERV bases · Kaji line');
  assert.equal(basesWords('en', false).title, 'Machines · mesh');
});
