// F-122-T04, T05, T06: alerts/1 read from any producer, its episodes in the ledger, the night classes and the delivery
// lines. Invented data only. Grover's answer is its real contract fixture: test/fixtures/contracts/grover-alerts.json,
// copied byte for byte from Grover 4d36bcf160763bd97235ce69c7725d443d15dea9 (docs/contracts/grover-alerts.json, Grover#140).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  alertLine,
  lasted,
  parseAlertSnapshot,
  seriousAtNight,
  validateAlertsConfig,
  type AlertLevel,
} from '../src/alerts.ts';
import { Store } from '../src/store.ts';

const GROVER = JSON.parse(readFileSync('test/fixtures/contracts/grover-alerts.json', 'utf8')) as { answer: unknown[] };
const T0 = Date.parse('2030-03-04T10:00:00Z');
const at = (min: number) => new Date(T0 + min * 60_000);

function envelope(alerts: object[], producer = 'fpvbuddy') {
  return JSON.stringify({ contract: 'alerts/1', producer, alerts });
}
function battery(extra: object = {}) {
  return {
    key: 'battery:b-7:storage',
    since: T0,
    level: 'warn',
    message: 'Store battery #7 (charged)',
    subject: { type: 'battery', id: 'b-7' },
    announceClear: false,
    ...extra,
  };
}

test('Grover legacy: the real contract fixture reads as alerts/1 from producer grover, roomId as scope', () => {
  const s = parseAlertSnapshot(JSON.stringify(GROVER.answer));
  assert.equal(s.producer, 'grover');
  assert.equal(s.skipped, 0);
  assert.equal(s.alerts.length, GROVER.answer.length);
  const tank = s.alerts.find((a) => a.key === 'probe:tank-grow:below')!;
  assert.equal(tank.scope, 'grow-1');
  assert.deepEqual(tank.subject, { type: 'probe', id: 'tank-grow' });
  assert.equal(tank.context?.roomId, 'grow-1');
  assert.equal(tank.context?.probeKind, 'water_level');
  assert.equal(tank.announceClear, true);
  const agent = s.alerts.find((a) => a.key === 'agent:pi-1')!;
  assert.deepEqual(agent.subject, { type: 'agent', id: 'pi-1' });
});

test('alerts/1 envelope: scope optional, a bad entry skipped and counted, an unknown major refused', () => {
  const s = parseAlertSnapshot(
    envelope([battery(), { key: 'has space', since: T0, level: 'warn', message: 'x' }, { key: 'k', since: T0 }]),
  );
  assert.equal(s.producer, 'fpvbuddy');
  assert.equal(s.alerts.length, 1);
  assert.equal(s.skipped, 2);
  assert.equal(s.alerts[0]!.scope, undefined);
  assert.equal(s.alerts[0]!.announceClear, false);
  assert.throws(
    () => parseAlertSnapshot(JSON.stringify({ contract: 'alerts/2', producer: 'x', alerts: [] })),
    /alerts\/2/,
  );
  assert.throws(() => parseAlertSnapshot('not json'), /not JSON/);
  assert.throws(() => parseAlertSnapshot('{"alerts":[]}'), /not alerts\/1/);
  const long = parseAlertSnapshot(envelope([battery({ message: '**bold**\u0007 ' + 'x'.repeat(2000) })]));
  assert.equal(long.alerts[0]!.message.length, 300, 'capped');
  assert.ok(!/\u0007/.test(long.alerts[0]!.message), 'control characters stripped');
});

test('night classes follow each producer table in 🚦 Coordinator SOLUTION.md; unknown is serious', () => {
  const g = (key: string, level: AlertLevel = 'warn', probeKind?: string) =>
    seriousAtNight('grover', { key, level, ...(probeKind ? { context: { probeKind } } : {}) });
  assert.equal(g('probe:ph-1:below', 'warn', 'ph'), true);
  assert.equal(g('probe:ec-1:above', 'warn', 'ec'), true);
  assert.equal(g('feed:pot-1', 'bad'), true);
  assert.equal(g('timer:pump-1'), true);
  assert.equal(g('stuck:pump-1', 'bad'), true);
  assert.equal(g('probe:t-1:above', 'warn', 'air_temperature'), false);
  assert.equal(g('probe:t-2:below', 'warn', 'water_temperature'), false);
  assert.equal(g('probe:tank:below', 'warn', 'water_level'), false);
  assert.equal(g('feed:pot-1', 'warn'), false);
  assert.equal(g('agent:pi-1', 'bad'), false);
  assert.equal(g('probe:x:above'), true, 'a probe whose kind cannot be read');
  assert.equal(g('something:new'), true, 'an unknown key shape');
  assert.equal(seriousAtNight('fpvbuddy', { key: 'battery:b-7:storage', level: 'warn' }), false);
  assert.equal(seriousAtNight('fpvbuddy', { key: 'battery:b-7:fire', level: 'warn' }), true);
  assert.equal(seriousAtNight('hobo', { key: 'departure:x', level: 'warn' }), true, 'a producer with no table');
  // The fixture's alerts, as Grover's own classifier (apps/hub/src/nerv-watch.ts) splits them: all three minor.
  const s = parseAlertSnapshot(JSON.stringify(GROVER.answer));
  assert.deepEqual(
    s.alerts.map((a) => seriousAtNight(s.producer, a)),
    [false, false, false],
  );
});

test('delivery lines: <Producer> · <scope>: <message>, without a scope <Producer>: <message>, in en and it', () => {
  assert.equal(
    alertLine('grover', { scope: 'tent-a', message: 'Tank low.' }, 'raised', 'en'),
    'Grover · tent-a: Tank low.',
  );
  assert.equal(alertLine('fpvbuddy', { message: 'Store battery #7' }, 'raised', 'it'), 'FPVBuddy: Store battery #7');
  assert.equal(
    alertLine('grover', { scope: 'tent-a', message: 'Tank low.' }, 'cleared', 'en', 130 * 60_000),
    'Grover · tent-a cleared after 2 h 10 min: Tank low.',
  );
  assert.equal(
    alertLine('grover', { scope: 'tent-a', message: 'Tank low.' }, 'cleared', 'it', 45 * 60_000),
    'Grover · tent-a risolto dopo 45 min: Tank low.',
  );
  assert.equal(alertLine('grover', { message: 'Feed stopped.' }, 'escalated', 'en'), 'Grover worse: Feed stopped.');
  assert.equal(
    alertLine('grover', { message: 'Feed stopped.' }, 'escalated', 'it'),
    'Grover peggiorato: Feed stopped.',
  );
  assert.equal(alertLine('fpvbuddy', { message: 'Store it' }, 'repeat', 'it'), 'FPVBuddy promemoria: Store it');
  assert.equal(lasted(30_000, 'en'), 'under 1 min');
  assert.equal(lasted(26 * 3_600_000, 'it'), '1 g 2 h');
});

test('config: producers by registered server, pollSeconds 30 to 600, each server once', () => {
  assert.deepEqual(validateAlertsConfig({ producers: [{ server: 'grover', tool: 'grover_alerts' }] }), {
    producers: [{ server: 'grover', tool: 'grover_alerts', pollSeconds: 60 }],
  });
  for (const bad of [
    { producers: [{ server: 'grover', tool: 'grover_alerts', pollSeconds: 601 }] },
    { producers: [{ server: 'grover', tool: 'grover_alerts', pollSeconds: 10 }] },
    {
      producers: [
        { server: 'grover', tool: 'a' },
        { server: 'grover', tool: 'b' },
      ],
    },
    { producers: [{ server: 'grover' }] },
    { producers: [], other: 1 },
  ])
    assert.throws(() => validateAlertsConfig(bad), /Invalid alerts/);
});

function ledger() {
  const store = new Store(':memory:');
  const deliveries = () => store.inbox() as { id: string; kind: string; message: string }[];
  return {
    store,
    read: (instance: string, text: string, min: number, language: 'it' | 'en' = 'en') =>
      store.ingestAlerts(instance, { text }, language, at(min)),
    fail: (instance: string, error: string, min: number) => store.ingestAlerts(instance, { error }, 'en', at(min)),
    messages: () =>
      deliveries()
        .map((d) => d.message)
        .reverse(),
    deliveries,
  };
}

test('episodes: a raise once, a clear after two absent reads, a one-read gap absorbed, a re-raise is new', () => {
  const l = ledger();
  try {
    const a = envelope([battery({ announceClear: true })]);
    const none = envelope([]);
    assert.equal(l.read('fpv', a, 0).delivered.length, 1);
    l.read('fpv', a, 1);
    l.read('fpv', a, 2);
    assert.equal(l.messages().length, 1, 'a repeat inside the episode is not re-sent');
    l.read('fpv', none, 3);
    l.read('fpv', a, 4);
    assert.equal(l.messages().length, 1, 'one missing read is absorbed');
    l.read('fpv', none, 5);
    l.fail('fpv', 'unreachable', 6);
    l.fail('fpv', 'unreachable', 7);
    assert.equal(l.messages().length, 1, 'a failed read is never a clear');
    l.read('fpv', none, 8);
    l.read('fpv', none, 9);
    assert.deepEqual(l.messages(), [
      'FPVBuddy: Store battery #7 (charged)',
      'FPVBuddy cleared after 8 min: Store battery #7 (charged)',
    ]);
    l.read('fpv', envelope([battery({ since: T0 + 600_000, announceClear: true })]), 10);
    assert.equal(l.messages().length, 3, 'the same key with a new since is a new episode');
  } finally {
    l.store.close();
  }
});

test('repeat: a higher repeat.n delivers one reminder and no clear; missed reminders send one, not two', () => {
  const l = ledger();
  try {
    l.read('fpv', envelope([battery()]), 0, 'it');
    l.read('fpv', envelope([battery({ repeat: { n: 1, at: T0 } })]), 1, 'it');
    l.read('fpv', envelope([battery({ repeat: { n: 1, at: T0 } })]), 2, 'it');
    l.read('fpv', envelope([battery({ repeat: { n: 3, at: T0 } })]), 3, 'it');
    assert.deepEqual(l.messages(), [
      'FPVBuddy: Store battery #7 (charged)',
      'FPVBuddy promemoria: Store battery #7 (charged)',
      'FPVBuddy promemoria: Store battery #7 (charged)',
    ]);
    assert.equal(l.deliveries().filter((d) => d.kind === 'alert').length, 3);
  } finally {
    l.store.close();
  }
});

test('F-122-T05: a level rising from warn to bad on an open episode is delivered once; a falling one is not', () => {
  const l = ledger();
  try {
    const feed = (level: AlertLevel, message: string) =>
      JSON.stringify([{ key: 'feed:pot-1', roomId: 'tent-a', potId: 'pot-1', level, message, since: T0 }]);
    l.read('grover', feed('warn', 'Feed refused: tank low.'), 0);
    l.read('grover', feed('bad', 'Feed stopped partway: all off.'), 1);
    l.read('grover', feed('warn', 'Feed refused: tank low.'), 2);
    l.read('grover', feed('bad', 'Feed stopped partway: all off.'), 3);
    assert.deepEqual(l.messages(), [
      'Grover · tent-a: Feed refused: tank low.',
      'Grover · tent-a worse: Feed stopped partway: all off.',
    ]);
  } finally {
    l.store.close();
  }
});

test('F-122-T06: announceClear false records the clear in the inbox only, without push or Telegram', () => {
  const l = ledger();
  try {
    l.read('fpv', envelope([battery()]), 0);
    l.read('fpv', envelope([]), 1);
    const out = l.read('fpv', envelope([]), 2);
    assert.deepEqual(
      out.delivered.map((d) => [d.event, d.kind]),
      [['cleared', 'alert_inbox']],
    );
    const clear = l.deliveries().find((d) => d.kind === 'alert_inbox')!;
    assert.match(clear.message, /^FPVBuddy cleared after 2 min: /);
    assert.deepEqual(l.store.deliveryState(clear.id), {}, 'no channel queued');
  } finally {
    l.store.close();
  }
});

test('F-122-T08: one stuck: episode is delivered once and its clear once, with Grover text and room', () => {
  const l = ledger();
  try {
    const message = 'Pump pump-1 did not switch off and may still be on.';
    const stuck = JSON.stringify([{ key: 'stuck:pump-1', roomId: 'tent-a', level: 'bad', message, since: T0 }]);
    l.read('grover', stuck, 0);
    l.read('grover', stuck, 1);
    l.read('grover', '[]', 2);
    l.read('grover', '[]', 3);
    l.read('grover', '[]', 4);
    assert.deepEqual(l.messages(), [
      'Grover · tent-a: Pump pump-1 did not switch off and may still be on.',
      'Grover · tent-a cleared after 3 min: Pump pump-1 did not switch off and may still be on.',
    ]);
    assert.equal(l.deliveries().filter((d) => d.kind === 'alert').length, 2);
  } finally {
    l.store.close();
  }
});

test('instances are separate ledgers; reads record the last success and the current failure', () => {
  const l = ledger();
  try {
    const grover = JSON.stringify(GROVER.answer);
    l.read('grover-a', grover, 0);
    l.read('grover-b', grover, 0);
    assert.equal(l.messages().length, 6, 'two hubs, each delivers its own');
    l.fail('grover-b', 'grover-b is unreachable', 1);
    const reads = l.store.alertReads();
    assert.deepEqual(
      reads.map((r) => [r.instance, r.okAt, r.failingSince, r.reason]),
      [
        ['grover-a', at(0).toISOString(), null, null],
        ['grover-b', at(0).toISOString(), at(1).toISOString(), 'grover-b is unreachable'],
      ],
    );
    l.read('grover-b', 'garbage', 2);
    assert.equal(l.store.alertReads()[1]!.failingSince, at(1).toISOString(), 'an unreadable answer is a failed read');
  } finally {
    l.store.close();
  }
});
