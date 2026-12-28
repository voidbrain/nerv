import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, it } from 'node:test';
import type { CodingJobNotice } from '../src/coding-job-notice.ts';
import { databasePath, readConfig } from '../src/config.ts';
import { drainNotices } from '../src/drain-notices.ts';
import { failingNow, FAILURES_FILE } from '../src/failure-tracker.ts';
import { DEFAULT_QUEUE_RUNNER } from '../src/queue-runs.ts';
import { QueueSupervisor } from '../src/queue-supervisor.ts';
import { Runtime } from '../src/runtime.ts';
import { checkStalls, StallLedger } from '../src/stall-watch.ts';
import { Store } from '../src/store.ts';
import { TelegramApi, TelegramChannel } from '../src/telegram.ts';
import type { AutoUpdateEvaluation } from '../src/update-policy.ts';
import { resultLevel } from '../src/update-scheduler.ts';
import { fakeBotApi, fakePushService, until, wait } from './fixtures/delivery-fakes.ts';

// F-249-T02 (owner 2026-12-22): an important notice goes out at once (push first, Telegram after the deadline when it is
// not opened); info and debug reach neither channel one by one; the daily digest holds each info notice once and goes to
// Telegram only. A notice with no level is sent at once.
const OWNER = 5150;
const TOKEN = '123456:' + 'e'.repeat(35);
type Fakes = { push: Awaited<ReturnType<typeof fakePushService>>; bot: Awaited<ReturnType<typeof fakeBotApi>> };
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

function makeHome(extra: Record<string, unknown> = {}): string {
  const home = mkdtempSync(join(tmpdir(), 'nerv-notice-levels-'));
  cleanups.push(() => rmSync(home, { recursive: true, force: true }));
  writeFileSync(
    join(home, 'config.json'),
    JSON.stringify({
      port: 4317,
      language: 'en',
      timeZone: 'UTC',
      models: {},
      base: { id: 'NERV-01', name: 'NERV-01' },
      brief: { at: '08:00' },
      ...extra,
    }),
  );
  return home;
}
async function fakes(): Promise<Fakes> {
  const push = await fakePushService(201);
  const bot = await fakeBotApi(TOKEN);
  cleanups.push(
    () => push.close(),
    () => bot.close(),
  );
  return { push, bot };
}
/** One life of the service: the store and Telegram's channel over the home, until `stop`. */
async function serve(home: string, f: Fakes, o: { device?: boolean; fallbackMs?: number } = {}) {
  const store = new Store(databasePath(home), undefined, { home });
  if (o.device) store.savePushSubscription(f.push.subscription);
  const channel = new TelegramChannel({
    api: new TelegramApi(TOKEN, f.bot.base),
    store,
    chatId: OWNER,
    statePath: join(home, 'telegram-state.json'),
    log: () => {},
    pushFallbackMs: o.fallbackMs ?? 60_000,
  });
  await channel.start(40);
  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    await channel.stop();
    store.close();
  };
  cleanups.push(stop);
  return { store, stop };
}
const telegrams = (f: Fakes, text: string) => f.bot.sent.filter((t) => t.includes(text)).length;
const pushes = (f: Fakes, text: string) => f.push.received.filter((p) => JSON.stringify(p).includes(text)).length;
const level = (l: 'important' | 'info' | 'debug') => ({ level: l });
const messages = (store: Store) => (store.inbox() as { id: string; message: string }[]).map((d) => d.message);

describe('F-249-T02 levels, from the notice to push and Telegram', () => {
  it('important: pushed, then Telegram once when unopened, never when opened; info, debug: neither, but in the inbox', async () => {
    const f = await fakes();
    const { store } = await serve(makeHome(), f, { device: true, fallbackMs: 1200 });
    store.addBrief('IMPORTANT unopened', new Date(), undefined, level('important'));
    store.addBrief('IMPORTANT opened', new Date(), undefined, level('important'));
    store.addBrief('INFO outcome', new Date(), undefined, level('info'));
    store.addBrief('DEBUG trace', new Date(), undefined, level('debug'));
    await until(() => f.push.received.length === 2);
    const opened = f.push.received.find((p) => JSON.stringify(p).includes('IMPORTANT opened'))!;
    assert.ok(store.pushOpened(opened.notification.data.receipt as string));
    assert.equal(telegrams(f, 'IMPORTANT'), 0, 'the push goes first');
    await until(() => telegrams(f, 'IMPORTANT unopened') === 1);
    await wait(1500);
    assert.equal(telegrams(f, 'IMPORTANT unopened'), 1, 'one Telegram copy');
    assert.equal(telegrams(f, 'IMPORTANT opened'), 0);
    for (const text of ['INFO outcome', 'DEBUG trace']) {
      assert.equal(pushes(f, text), 0, text);
      assert.equal(telegrams(f, text), 0, text);
      assert.ok(messages(store).includes(text), `${text} stays in the inbox`);
    }
  });

  it('a notice with no level, or in a config that cannot be read, is sent at once, never dropped', async () => {
    const f = await fakes();
    const home = makeHome();
    const { store } = await serve(home, f);
    store.addBrief('NO LEVEL');
    await until(() => telegrams(f, 'NO LEVEL') === 1);
    const config = readFileSync(join(home, 'config.json'), 'utf8');
    writeFileSync(join(home, 'config.json'), '{ broken');
    store.addBrief('INFO unreadable config', new Date(), undefined, level('info'));
    writeFileSync(join(home, 'config.json'), config);
    await until(() => telegrams(f, 'INFO unreadable config') === 1);
  });

  for (const [setting, sent, held] of [
    ['important', ['IMPORTANT'], ['INFO', 'DEBUG']],
    ['info', ['IMPORTANT', 'INFO'], ['DEBUG']],
    ['all', ['IMPORTANT', 'INFO', 'DEBUG'], []],
  ] as const)
    it(`notices.telegramLevel ${setting}: sends ${sent.join(', ')} at once`, async () => {
      const f = await fakes();
      const { store } = await serve(makeHome({ notices: { telegramLevel: setting } }), f);
      store.addBrief('DEBUG n', new Date(), undefined, level('debug'));
      store.addBrief('INFO n', new Date(), undefined, level('info'));
      store.addBrief('IMPORTANT n', new Date(), undefined, level('important'));
      await until(() => telegrams(f, 'IMPORTANT n') === 1);
      for (const s of sent) assert.equal(telegrams(f, `${s} n`), 1, s);
      for (const h of held) assert.equal(telegrams(f, `${h} n`), 0, h);
    });

  it('reminders and the morning brief are sent as before at the strictest level', async () => {
    const f = await fakes();
    const { store } = await serve(makeHome(), f);
    store.add('Water the plants', new Date(Date.now() + 1000).toISOString());
    store.tick(new Date(Date.now() + 2000));
    store.addBrief('MORNING BRIEF', new Date(), '2030-03-04', level('info'));
    await until(() => telegrams(f, 'Water the plants') === 1 && telegrams(f, 'MORNING BRIEF') === 1);
  });
});

describe('F-249-T02 the daily digest', () => {
  const at = (day: number, time: string) => new Date(`2030-03-0${day}T${time}:00Z`);
  const info = (store: Store, text: string, when: Date) => store.addBrief(text, when, undefined, level('info'));

  it('holds every info notice once, on Telegram only, across a restart and a missed digest time', async () => {
    const f = await fakes();
    const home = makeHome();
    const first = await serve(home, f, { device: true, fallbackMs: 200 });
    first.store.tick(at(1, '09:00')); // the first day has nothing to tell
    info(first.store, 'INFO one', at(1, '10:00'));
    first.store.addCodingJobNotice('INFO job line', undefined, {
      outcome: 'done',
      jobId: 'j1',
      repoId: 'alpha',
      stepId: 'F-001-T01',
      prUrl: 'https://github.com/example/alpha/pull/12',
    });
    first.store.addBrief('DEBUG hidden', at(1, '10:00'), undefined, level('debug'));
    first.store.tick(at(1, '23:00'));
    first.store.tick(at(2, '07:59'));
    await wait(200);
    assert.equal(telegrams(f, 'INFO one'), 0, 'not before the digest time');
    await first.stop();

    // Down at 08:00: the first tick after it, in the next life, sends the digest.
    const second = await serve(home, f, { fallbackMs: 200 });
    second.store.tick(at(2, '11:00'));
    second.store.tick(at(2, '11:01'));
    await until(() => telegrams(f, 'INFO one') === 1);
    info(second.store, 'INFO two', at(2, '12:00'));
    second.store.tick(at(2, '12:01'));
    await second.stop();

    const third = await serve(home, f, { fallbackMs: 200 });
    third.store.tick(at(2, '13:00'));
    await wait(400);
    assert.equal(telegrams(f, 'INFO two'), 0, 'one digest a day');
    third.store.tick(at(3, '08:00'));
    await until(() => telegrams(f, 'INFO two') === 1);
    third.store.tick(at(4, '08:00'));
    await wait(500);
    assert.equal(telegrams(f, 'INFO one'), 1);
    assert.equal(telegrams(f, 'F-001-T01 · PR #12'), 1, 'a job is one line, with its PR');
    assert.equal(telegrams(f, 'INFO two'), 1);
    assert.equal(telegrams(f, 'DEBUG hidden'), 0, 'debug is never in it');
    assert.equal(f.bot.sent.length, 2, 'a day with nothing held sends nothing');
    assert.equal(f.push.received.length, 0, 'never pushed');
    assert.equal(
      (
        third.store.db.prepare("SELECT count(*) AS n FROM delivery_channels WHERE channel='push'").get() as {
          n: number;
        }
      ).n,
      0,
      'never queued for push',
    );
  });

  it('splits a long day into messages that together hold every notice once', () => {
    const home = makeHome();
    const store = new Store(databasePath(home), undefined, { home });
    cleanups.push(() => store.close());
    store.tick(at(1, '09:00'));
    for (let i = 0; i < 120; i++) info(store, `INFO n${i}. ${'word '.repeat(30)}`, at(1, '10:00'));
    const before = new Set((store.inbox() as { id: string }[]).map((d) => d.id));
    store.tick(at(2, '08:00'));
    const digests = (store.inbox() as { id: string; message: string }[]).filter((d) => !before.has(d.id));
    assert.ok(digests.length > 1);
    assert.ok(digests.every((d) => d.message.length <= 4000));
    const all = digests.map((d) => d.message).join('\n');
    for (let i = 0; i < 120; i++) assert.equal(all.split(`INFO n${i}.`).length - 1, 1, `n${i}`);
  });

  it('never tells an alert cleared in the inbox only, which no channel sends', async () => {
    const f = await fakes();
    const { store } = await serve(makeHome(), f);
    const alert = { key: 'battery:b-7', since: Date.parse('2030-03-01T09:30:00Z'), level: 'warn', message: 'Store #7' };
    const read = (alerts: unknown[]) =>
      store.ingestAlerts(
        'fpv',
        { text: JSON.stringify({ contract: 'alerts/1', producer: 'fpvbuddy', alerts }) },
        'en',
        at(1, '10:00'),
      );
    store.tick(at(1, '09:00'));
    read([{ ...alert, announceClear: false }]);
    read([]);
    read([]);
    assert.ok(messages(store).some((m) => m.includes('cleared after')));
    store.tick(at(2, '08:00'));
    await until(() => telegrams(f, 'Store #7') === 1);
    await wait(200);
    assert.equal(telegrams(f, 'cleared after'), 0);
  });

  it('an error in it is logged once and never stops the tick; the digest goes out when it can', () => {
    const home = makeHome();
    const store = new Store(databasePath(home), undefined, { home });
    cleanups.push(() => store.close());
    store.tick(at(1, '09:00'));
    info(store, 'INFO one', at(1, '10:00'));
    store.add('Water the plants', at(2, '08:00').toISOString());
    store.db.exec('ALTER TABLE notice_digests RENAME TO broken');
    const logged: string[] = [];
    const error = console.error;
    console.error = (...a: unknown[]) => void logged.push(a.join(' '));
    try {
      assert.equal(store.tick(at(2, '08:01')), 1, 'the due reminder is delivered');
      store.tick(at(2, '08:02'));
    } finally {
      console.error = error;
    }
    assert.equal(logged.filter((l) => l.startsWith('Daily digest failed')).length, 1);
    store.db.exec('ALTER TABLE broken RENAME TO notice_digests');
    store.tick(at(2, '08:03'));
    assert.ok(messages(store).some((m) => m.includes('• INFO one')));
  });

  for (const broken of ['table', 'config'] as const)
    it(`failing for a whole day (${broken}) is one important notice and a line on Health, across restarts, until it works`, () => {
      const home = makeHome();
      const failures = join(home, FAILURES_FILE);
      const config = join(home, 'config.json');
      const healthy = readFileSync(config, 'utf8');
      const run = (...times: Date[]) => {
        const store = new Store(databasePath(home), undefined, { home });
        try {
          for (const t of times)
            try {
              store.tick(t);
            } catch {
              // An unreadable config stops the rest of the tick, as before.
            }
          return messages(store).filter((m) => m.startsWith('The daily digest'));
        } finally {
          store.close();
        }
      };
      const error = console.error;
      console.error = () => {};
      try {
        run(at(1, '09:00'));
        if (broken === 'config') writeFileSync(config, '{');
        const failing = (...times: Date[]) => {
          if (broken === 'config') return run(...times);
          const store = new Store(databasePath(home), undefined, { home });
          store.db.exec('DROP TABLE notice_digests');
          try {
            for (const t of times) store.tick(t);
            return messages(store).filter((m) => m.startsWith('The daily digest'));
          } finally {
            store.close();
          }
        };
        assert.deepEqual(failing(at(2, '08:00'), at(2, '08:01'), at(2, '23:59')), []);
        assert.deepEqual(failing(at(3, '00:01'), at(3, '07:59')), [], 'a new date is not a whole day');
        assert.deepEqual(failingNow(failures), []);
        const told = failing(at(3, '08:01'), at(3, '08:02'), at(3, '20:00'));
        assert.equal(told.length, 1);
        assert.match(told[0]!, /^The daily digest of notices failed for a whole day \(.+\); .*inbox/);
        assert.equal(failingNow(failures).length, 1, 'on Health');
        if (broken === 'config') writeFileSync(config, healthy);
        assert.equal(run(at(4, '08:01')).length, 2, 'and once that it works again');
        assert.deepEqual(failingNow(failures), []);
      } finally {
        console.error = error;
      }
    });

  it('a whole-day failure the inbox could not take is told at the next tick', () => {
    const home = makeHome();
    const store = new Store(databasePath(home), undefined, { home });
    cleanups.push(() => store.close());
    const error = console.error;
    console.error = () => {};
    try {
      store.db.exec('DROP TABLE notice_digests');
      store.tick(at(2, '08:00'));
      store.db.exec(
        "CREATE TRIGGER full BEFORE INSERT ON deliveries BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END",
      );
      store.tick(at(3, '08:00'));
      store.db.exec('DROP TRIGGER full');
      const told = () => messages(store).filter((m) => m.startsWith('The daily digest'));
      assert.deepEqual(told(), []);
      store.tick(at(3, '08:01'));
      store.tick(at(3, '08:02'));
      assert.equal(told().length, 1);
    } finally {
      console.error = error;
    }
  });

  it('keeps a closing sweep’s result, and says where the rest of a longer notice is', () => {
    const home = makeHome();
    const store = new Store(databasePath(home), undefined, { home });
    cleanups.push(() => store.close());
    store.tick(at(1, '09:00'));
    const sweep = [
      'Closing sweep: PRs that merged after their batch closed.',
      'Can close (PR merged, CI on main green on the first attempt; NERV closes them in one records-only PR per repository, which nobody has to approve; it does not merge it):',
      '- alpha: alpha:F-001-T01 · #11, alpha:F-001-T02 · #12',
      'Steps only you can check (kept implemented):',
      '- beta:F-002-T03 · #13 · look at the page on a phone',
    ].join('\n');
    info(store, sweep, at(1, '10:00'));
    info(store, `LONG ${'x'.repeat(2000)} END`, at(1, '10:01'));
    store.tick(at(2, '08:00'));
    const digest = messages(store).find((m) => m.startsWith('Notices since'))!;
    assert.match(digest, /alpha:F-001-T02 · #12/);
    assert.match(digest, /beta:F-002-T03 · #13 · look at the page on a phone\n/);
    assert.match(digest, /• LONG x+… \(the rest is in the inbox\)$/);
  });

  it('is marked in the inbox feed, so the Mac app shows no banner for it', () => {
    const home = makeHome();
    const store = new Store(databasePath(home), undefined, { home });
    cleanups.push(() => store.close());
    store.tick(at(1, '09:00'));
    info(store, 'INFO one', at(1, '10:00'));
    store.tick(at(2, '08:00'));
    const items = store.inboxPage(0, 5).items;
    assert.deepEqual(
      items.map((i) => [i.held, i.digest]),
      [
        [true, undefined],
        [undefined, true],
      ],
    );
  });

  it('with the brief off it goes out when quiet hours end, in the owner’s language', () => {
    const home = makeHome({ language: 'it', watch: { triggers: [], quietHours: { from: '22:00', until: '07:00' } } });
    const config = JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')) as Record<string, unknown>;
    delete config.brief;
    writeFileSync(join(home, 'config.json'), JSON.stringify(config));
    const store = new Store(databasePath(home), undefined, { home });
    cleanups.push(() => store.close());
    store.tick(at(1, '09:00'));
    info(store, 'INFO uno', at(1, '10:00'));
    store.tick(at(2, '06:59'));
    assert.equal(messages(store).length, 1);
    store.tick(at(2, '07:00'));
    assert.ok(messages(store).some((m) => /^Notifiche dall'ultimo riepilogo \(1\):\n• INFO uno$/.test(m)));
  });
});

describe('F-249-T02 what each sender passes', () => {
  const heldLevel = (store: Store, text: string) => {
    const row = store.db
      .prepare(
        'SELECT l.level FROM deliveries d LEFT JOIN delivery_levels l ON l.delivery_id=d.id WHERE instr(d.message, ?) > 0',
      )
      .get(text) as { level: string | null } | undefined;
    assert.ok(row, `no inbox item with "${text}"`);
    return row.level;
  };
  const open = (extra: Record<string, unknown> = {}) => {
    const home = makeHome(extra);
    const store = new Store(databasePath(home), undefined, { home });
    cleanups.push(() => store.close());
    return store;
  };

  it('coding jobs: a failure is important when started by hand, info for a queue or a lane; waiting without a card is important', () => {
    const store = open();
    const n = (o: Partial<CodingJobNotice>): CodingJobNotice => ({ outcome: 'failed', jobId: 'j', repoId: 'a', ...o });
    store.addCodingJobNotice('by hand', undefined, n({}));
    store.addCodingJobNotice('of a queue', undefined, n({ queue: 2 }));
    store.addCodingJobNotice('of a lane', undefined, n({ lane: 'lane-1a2b3c4d' }));
    store.addCodingJobNotice('changes you asked', undefined, n({ queue: 2, byOwner: true }));
    store.addCodingJobNotice('done job', undefined, n({ outcome: 'done' }));
    store.addCodingJobNotice('skipped job', undefined, n({ outcome: 'skipped' }));
    store.addCodingJobNotice('restarted job', undefined, n({ outcome: 'started' }));
    store.addCodingJobNotice('needs you', undefined, n({ outcome: 'waiting' }));
    store.addCodingJobNotice('has a card', undefined, n({ outcome: 'waiting' }), 'debug');
    assert.deepEqual(
      [
        'by hand',
        'of a queue',
        'of a lane',
        'changes you asked',
        'done job',
        'skipped job',
        'restarted job',
        'needs you',
        'has a card',
      ].map((t) => heldLevel(store, t)),
      ['important', 'info', 'info', 'important', 'info', 'info', 'debug', 'important', 'debug'],
    );
  });

  it('module alerts: bad and worse are urgent (F-249-T03), warn and cleared are info', () => {
    const store = open();
    const since = Date.parse('2030-03-01T10:00:00Z');
    const read = (alerts: unknown[]) =>
      store.ingestAlerts(
        'grover',
        { text: JSON.stringify({ contract: 'alerts/1', producer: 'grover', alerts }) },
        'en',
      );
    const warn = { key: 'feed:a', since, level: 'warn', message: 'feed late' };
    const bad = { key: 'probe:b:below', since, level: 'bad', message: 'soil dry' };
    read([warn, bad]);
    assert.equal(heldLevel(store, 'Grover: feed late'), 'info');
    assert.equal(heldLevel(store, 'Grover: soil dry'), 'urgent');
    read([{ ...warn, level: 'bad' }]);
    assert.equal(heldLevel(store, 'Grover worse: feed late'), 'urgent');
    read([]);
    assert.equal(heldLevel(store, 'Grover cleared after'), 'info');
  });

  it('a drain is debug', () => {
    const seen: string[] = [];
    const store = open();
    drainNotices(store.db, { quiet: false, language: 'en', timeZone: 'UTC', send: (m) => (seen.push(m), 'x') });
    assert.deepEqual(seen, []);
    store.db.exec("INSERT INTO drain_notices(drain,started_delivery) VALUES('old','x')");
    store.watchPoll(new Date('2030-03-01T12:00:00Z'));
    assert.equal(heldLevel(store, 'no longer draining'), 'debug');
  });

  it('a queue supervisor’s low disk waits for the digest, its still-low disk goes out at once, as two messages', async () => {
    const f = await fakes();
    const { store } = await serve(makeHome(), f, { device: true, fallbackMs: 200 });
    const supervisor = new QueueSupervisor({
      db: new DatabaseSync(':memory:'),
      settings: () => ({ queues: 1 }),
      nodes: async () => [],
      repos: () => ['alpha'],
      queueRunner: () => DEFAULT_QUEUE_RUNNER,
      localModel: () => undefined,
      language: () => 'en',
      note: () => undefined,
      approval: () => null,
      act: async () => ({ approvalId: 'ap-1', outcome: 'approval', reason: 'invented' }),
      startStep: async () => ({ state: 'failed', reason: 'not in this test' }),
      notify: (message, l) => void store.addBrief(message, new Date(), undefined, { level: l }),
      freeGB: () => 12,
      sweep: async () => {},
      now: () => new Date('2030-01-08T10:00:00Z'),
    });
    await supervisor.tick();
    await wait(20);
    await supervisor.tick();
    await until(() => telegrams(f, 'Free space by hand') === 1);
    assert.equal(pushes(f, 'the disk is still low'), 1);
    assert.equal(heldLevel(store, 'The disk is nearly full'), 'info');
    assert.equal(telegrams(f, 'nearly full'), 0);
    assert.equal(pushes(f, 'nearly full'), 0);
  });

  it('"Nothing is moving" is two messages: the idle work important, the waiting PRs info; each said once', async () => {
    const store = open();
    const ledger = new StallLedger(store.db);
    const at = (min: number) => new Date(Date.parse('2030-01-08T09:00:00Z') + min * 60_000);
    const check = (now: Date) =>
      checkStalls({
        ledger,
        scan: async () => ({
          stalls: [
            { key: 'idle', kind: 'idle', what: ['alpha:S01'] },
            { key: 'no-lander:alpha', kind: 'no-lander', repo: 'alpha', what: ['#7'] },
          ],
          unread: [],
        }),
        notify: async (m, l) => void store.addBrief(m, now, undefined, { level: l }),
        language: 'en',
        timeZone: 'UTC',
        now,
      });
    await check(at(0));
    await check(at(60));
    await check(at(120));
    await check(at(180));
    assert.equal(heldLevel(store, 'No agent running'), 'important');
    assert.equal(heldLevel(store, 'green PR waits'), 'info');
    assert.equal(messages(store).length, 2);
  });

  it('updates: failed, uncertain or unhealthy is important, applied or refused is info, started is debug', () => {
    const e = (outcome: AutoUpdateEvaluation['outcome'], extra: object = {}) =>
      ({
        outcome,
        enabled: true,
        target: 'NERV-01',
        channel: 'main',
        reasons: [],
        recovery: [],
        ...extra,
      }) as unknown as AutoUpdateEvaluation;
    assert.equal(resultLevel(e('uncertain')), 'important');
    assert.equal(
      resultLevel(e('completed', { receipt: { steps: [], health: { ok: false, failures: ['x'] } } })),
      'important',
    );
    assert.equal(resultLevel(e('completed')), 'info');
    assert.equal(resultLevel(e('refused')), 'info');
    assert.equal(resultLevel(e('started')), 'debug');
  });

  it('the service: a level crosses to the store’s process, and /notices changes the setting in both languages', async () => {
    const home = makeHome();
    const runtime = new Runtime(databasePath(home), undefined, home);
    try {
      await runtime.ready();
      await runtime.notice('INFO over ipc', { level: 'info' });
      await runtime.notice('ALARM over ipc', { level: 'urgent' });
      const page = await runtime.inboxPage(0, 5);
      assert.equal(page.items.find((i) => i.message === 'INFO over ipc')?.held, true);
      assert.equal(page.items.find((i) => i.message === 'ALARM over ipc')?.urgent, true);
      const say = async (text: string) => (await runtime.chat(text, 'cli')).reply ?? '';
      assert.match(await say('/notices'), /important.*\/notices important\|info\|all/s);
      assert.match(await say('/notices info'), /info/);
      assert.equal(readConfig(home).notices?.telegramLevel, 'info');
      assert.match(await say('/notifiche tutte'), /^Notifiche inviate subito: tutte\./);
      assert.equal(readConfig(home).notices?.telegramLevel, 'all');
      assert.match(
        await say('/notifiche forse'),
        /^Non conosco "forse"\. Scegli: \/notifiche importanti\|informative\|tutte\.$/,
      );
      assert.match(await say('/notices maybe'), /^I do not know "maybe"\. Choose: \/notices important\|info\|all\.$/);
      assert.equal(readConfig(home).notices?.telegramLevel, 'all', 'an unknown level changes nothing');
      assert.match(await say('/notifiche informative'), /importanti e informative/);
      assert.equal(readConfig(home).notices?.telegramLevel, 'info');
      assert.match(await say('/notifiche importanti'), /solo le importanti/);
      assert.equal(readConfig(home).notices?.telegramLevel, 'important');
    } finally {
      await runtime.close();
    }
    writeFileSync(
      join(home, 'config.json'),
      JSON.stringify({
        ...JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')),
        notices: { telegramLevel: 'some' },
      }),
    );
    assert.throws(() => readConfig(home), /Invalid notices/);
  });
});
