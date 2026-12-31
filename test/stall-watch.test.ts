// F-191-T01: idle and overdue notices across the join: the scan goes through the stall ledger (SQLite) to one inbox
// item in a real Store, which every channel delivers (push first, Telegram fallback). Each stall is said once, clears
// itself, and an unreadable source changes nothing. The readers: green PRs from gh, a lander's lock, Land cards.
// Neutral invented data.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.ts';
import type { StallScan } from '../src/stall-notices.ts';
import {
  checkStalls,
  greenPrs,
  landCards,
  landerHeld,
  readStallInput,
  StallLedger,
  stallsView,
  type StallSources,
} from '../src/stall-watch.ts';
import type { NoticeLevel } from '../src/notice-levels.ts';
import { makeServer } from '../src/server.ts';
import { TelegramApi, TelegramChannel } from '../src/telegram.ts';
import { fakeBotApi, until, wait } from './fixtures/delivery-fakes.ts';
import type { AddressInfo } from 'node:net';

const T0 = new Date('2026-12-14T09:00:00Z');
const TOKEN = '123456:' + 'd'.repeat(35);
const at = (min: number) => new Date(T0.getTime() + min * 60_000);
const idle: StallScan = { stalls: [{ key: 'idle', kind: 'idle', what: ['alpha:S01'] }], unread: [] };
const briefs = (store: Store) =>
  (store.inbox() as { kind: string; message: string }[]).filter((d) => d.kind === 'brief').map((d) => d.message);

describe('checkStalls through the ledger to the inbox (F-191-T01)', () => {
  it('raises once when due, in one message, clears itself and starts again when it recurs', async () => {
    const store = new Store(':memory:');
    try {
      const ledger = new StallLedger(store.db);
      let scan = idle;
      const run = (now: Date) =>
        checkStalls({
          ledger,
          scan: async () => scan,
          notify: async (m) => void store.addBrief(m, now),
          language: 'en',
          timeZone: 'UTC',
          now,
        });
      assert.deepEqual(await run(at(0)), []);
      // B-454-T04: due after 1 hour (B-441-T02 made it 10 minutes; it was 2 h).
      assert.deepEqual(await run(at(59)), []);
      assert.deepEqual(briefs(store), []);
      assert.deepEqual(await run(at(60)), ['idle']);
      assert.deepEqual(briefs(store), [
        'Nothing is moving:\n• No agent running since today 09:00: 1 ready step waits (alpha:S01).',
      ]);
      // Said once: later checks send nothing more while it lasts, and Your turn lists it.
      assert.deepEqual(await run(at(180)), []);
      assert.deepEqual(
        ledger.open().map((r) => [r.key, r.since, r.raised]),
        [['idle', '2026-12-14T09:00:00.000Z', '2026-12-14T10:00:00.000Z']],
      );
      // An unreadable graph changes nothing; an agent running clears it.
      scan = { stalls: [], unread: ['idle'] };
      await run(at(190));
      assert.equal(ledger.open().length, 1);
      scan = { stalls: [], unread: [] };
      await run(at(200));
      assert.deepEqual(ledger.open(), []);
      // It recurs: a new since, and a new notice an hour later (B-441-T02: after the moving-again one).
      scan = idle;
      await run(at(300));
      assert.deepEqual(await run(at(359)), []);
      assert.deepEqual(await run(at(360)), ['idle']);
      assert.equal(briefs(store).length, 3);
    } finally {
      store.close();
    }
  });

  it('in quiet hours a due notice is held, and said once they end if it still holds (owner 2026-12-14)', async () => {
    const store = new Store(':memory:');
    try {
      const ledger = new StallLedger(store.db);
      let scan = idle;
      // Quiet from 10:30 to 12:00 (minutes 90 to 180 after T0).
      const quiet = (now: Date) => now >= at(90) && now < at(180);
      const run = (now: Date) =>
        checkStalls({
          ledger,
          scan: async () => scan,
          notify: async (m) => void store.addBrief(m, now),
          quiet,
          language: 'en',
          timeZone: 'UTC',
          now,
        });
      await run(at(0));
      assert.deepEqual(await run(at(120)), [], 'due, but quiet: held');
      assert.deepEqual(await run(at(179)), []);
      assert.deepEqual(briefs(store), []);
      assert.deepEqual(await run(at(180)), ['idle'], 'quiet over: said once');
      assert.deepEqual(await run(at(185)), []);
      assert.equal(briefs(store).length, 1);
      // A stall that clears while quiet is never said.
      scan = { stalls: [{ key: 'queue:1', kind: 'queue', since: at(70).toISOString(), what: [] }], unread: [] };
      const late = (now: Date) =>
        checkStalls({
          ledger,
          scan: async () => scan,
          notify: async (m) => void store.addBrief(m, now),
          quiet: () => true,
          language: 'en',
          timeZone: 'UTC',
          now,
        });
      assert.deepEqual(await late(at(100)), []);
      scan = { stalls: [], unread: [] };
      assert.deepEqual(await run(at(200)), []);
      assert.equal(briefs(store).length, 1);
    } finally {
      store.close();
    }
  });

  it('the stalls due in one check go out as one message per level (F-249-T02); only a failed delivery is tried again', async () => {
    const store = new Store(':memory:');
    try {
      const ledger = new StallLedger(store.db);
      const scan: StallScan = {
        stalls: [
          { key: 'overdue:alpha:audit', kind: 'overdue', repo: 'alpha', since: '2026-12-01', what: ['audit'] },
          { key: 'queue:1', kind: 'queue', since: '2026-12-14T08:00:00.000Z', what: [] },
        ],
        unread: [],
      };
      let fail: NoticeLevel | undefined = 'important';
      const run = (min: number) =>
        checkStalls({
          ledger,
          scan: async () => scan,
          notify: async (m, level) => {
            if (fail === level) throw new Error('inbox down');
            store.addBrief(m, at(min));
          },
          language: 'it',
          timeZone: 'UTC',
          now: at(min),
        });
      await assert.rejects(run(0), /inbox down/);
      assert.deepEqual(briefs(store), []);
      const queue = 'Niente si muove:\n• La coda prevista per oggi 08:00 non è partita.';
      fail = 'info';
      await assert.rejects(run(0), /inbox down/);
      assert.deepEqual(briefs(store), [queue]);
      fail = undefined;
      // Alone, an info stall waits its batch window (B-454-T02).
      assert.deepEqual(await run(0), []);
      assert.deepEqual(await run(30), ['overdue:alpha:audit']);
      assert.deepEqual(briefs(store).sort(), ['In ritardo:\n• Alpha: controllo generale in ritardo dal 1 dic.', queue]);
    } finally {
      store.close();
    }
  });
});

// B-441-T02 (owner 2026-12-17: "stuck when supposed to work is inacceptable"): an idle queue is said within minutes,
// once, and once more when it moves again; quiet hours hold it unless a night queue runs now; never beside a stuck card.
describe('the idle spell said at once in the day, and when it moves again (B-441-T02)', () => {
  const noLander: StallScan['stalls'][number] = {
    key: 'no-lander:alpha',
    kind: 'no-lander',
    repo: 'alpha',
    what: ['#7'],
  };
  const check = (store: Store, ledger: StallLedger, scan: () => StallScan, now: Date, extra = {}) =>
    checkStalls({
      ledger,
      scan: async () => scan(),
      notify: async (m) => void store.addBrief(m, now),
      language: 'en',
      timeZone: 'UTC',
      now,
      ...extra,
    });

  it('raises after 1 hour (B-454-T04), and says once when an agent runs again', async () => {
    const store = new Store(':memory:');
    try {
      const ledger = new StallLedger(store.db);
      let scan = idle;
      assert.deepEqual(await check(store, ledger, () => scan, at(0)), []);
      assert.deepEqual(await check(store, ledger, () => scan, at(59)), []);
      assert.deepEqual(await check(store, ledger, () => scan, at(60)), ['idle']);
      scan = { stalls: [], unread: [] };
      await check(store, ledger, () => scan, at(65));
      await check(store, ledger, () => scan, at(70));
      // The inbox lists the newest first.
      assert.deepEqual(briefs(store), [
        'Moving again:\n• An agent runs again (none since today 09:00).',
        'Nothing is moving:\n• No agent running since today 09:00: 1 ready step waits (alpha:S01).',
      ]);
    } finally {
      store.close();
    }
  });

  it('two queues that run again give one line each, naming the queue (B-454-T01)', async () => {
    const store = new Store(':memory:');
    try {
      const ledger = new StallLedger(store.db);
      const queue = (q: string) => ({
        key: `idle:queue:${q}`,
        kind: 'idle' as const,
        since: T0.toISOString(),
        what: ['no batch', 'waits'],
      });
      let scan: StallScan = { stalls: [queue('1'), queue('2')], unread: [] };
      await check(store, ledger, () => scan, at(0));
      await check(store, ledger, () => scan, at(60));
      scan = { stalls: [], unread: [] };
      await check(store, ledger, () => scan, at(65));
      assert.equal(
        briefs(store)[0],
        'Moving again:\n• Q-01 runs again (none since today 09:00).\n• Q-02 runs again (none since today 09:00).',
      );
    } finally {
      store.close();
    }
  });

  describe('one notice per queue and cause', () => {
    const queue = (causes: string, wait: string): StallScan => ({
      stalls: [
        {
          key: 'idle:queue:1',
          kind: 'idle',
          since: T0.toISOString(),
          what: [wait, 'checks again every minute'],
          causes: causes.split(' '),
        },
      ],
      unread: [],
    });
    const pr = queue('pr-limit', 'alpha has 41 open PRs');
    const held = queue('repo-held', 'repository alpha busy');
    const both = queue('pr-limit repo-held', 'alpha has 41 open PRs; repository beta busy');
    const line = (wait: string) =>
      `Nothing is moving:\n• Q-01 starts nothing since today 09:00: ${wait}. NERV checks again every minute.`;

    it('says a cause that changes in the same spell once, never one already said, and no false moving again', async () => {
      const store = new Store(':memory:');
      try {
        const ledger = new StallLedger(store.db);
        assert.deepEqual(await check(store, ledger, () => pr, at(60)), ['idle:queue:1']);
        assert.deepEqual(await check(store, ledger, () => pr, at(65)), []);
        // A cause that flips quickly waits until the last notice is 30 minutes old.
        assert.deepEqual(await check(store, ledger, () => held, at(70)), []);
        assert.deepEqual(await check(store, ledger, () => pr, at(80)), []);
        assert.deepEqual(await check(store, ledger, () => held, at(90)), ['idle:queue:1']);
        // Both causes said: neither coming back nor holding together is news, also after a restart.
        const restarted = new StallLedger(store.db);
        assert.deepEqual(await check(store, restarted, () => pr, at(95)), []);
        assert.deepEqual(await check(store, restarted, () => both, at(125)), []);
        assert.deepEqual(briefs(store), [line('repository alpha busy'), line('alpha has 41 open PRs')]);
        // The spell ends once; a new one, past the batch window, says its cause again.
        await check(store, restarted, () => ({ stalls: [], unread: [] }), at(130));
        assert.equal(briefs(store)[0], 'Moving again:\n• Q-01 runs again (none since today 09:00).');
        await check(store, restarted, () => ({ stalls: [], unread: [] }), at(160));
        assert.deepEqual(await check(store, restarted, () => pr, at(165)), ['idle:queue:1']);
      } finally {
        store.close();
      }
    });

    it('holds a cause that changes in quiet hours and says it after them; Your turn keeps the line meanwhile', async () => {
      const store = new Store(':memory:');
      try {
        const ledger = new StallLedger(store.db);
        await check(store, ledger, () => pr, at(60));
        assert.deepEqual(await check(store, ledger, () => held, at(70), { quiet: () => true }), []);
        assert.equal(stallsView(ledger, 'en', { now: at(70), timeZone: 'UTC' }).stalls.length, 1);
        assert.deepEqual(await check(store, ledger, () => held, at(90)), ['idle:queue:1']);
      } finally {
        store.close();
      }
    });

    it('a queue that clears and comes back inside the batch window is said again only for a new cause', async () => {
      const store = new Store(':memory:');
      try {
        const ledger = new StallLedger(store.db);
        await check(store, ledger, () => pr, at(60));
        await check(store, ledger, () => ({ stalls: [], unread: [] }), at(65));
        assert.deepEqual(await check(store, ledger, () => pr, at(70)), []);
        assert.deepEqual(await check(store, ledger, () => held, at(90)), ['idle:queue:1']);
      } finally {
        store.close();
      }
    });
  });

  it('an overdue procedure of a repository no queue works on is listed in Your turn, never pushed (B-454-T03)', async () => {
    const store = new Store(':memory:');
    try {
      const ledger = new StallLedger(store.db);
      const overdue = (repo: string) => ({
        key: `overdue:${repo}:audit`,
        kind: 'overdue' as const,
        repo,
        since: '2026-12-01',
        what: ['audit'],
      });
      const scan: StallScan = { stalls: [overdue('alpha'), overdue('beta')], unread: [] };
      // A queue works on alpha: its overdue audit is said; beta's only waits in Your turn.
      // B-454-T02: the pushed one waits the 30-minute window first.
      assert.deepEqual(await check(store, ledger, () => scan, at(0), { queueRepos: () => new Set(['alpha']) }), []);
      const keys = await check(store, ledger, () => scan, at(30), { queueRepos: () => new Set(['alpha']) });
      assert.deepEqual(keys, ['overdue:alpha:audit']);
      assert.deepEqual(briefs(store), ['Late:\n• Alpha: health check late since 1 Dec.']);
      const view = stallsView(ledger, 'en', { now: at(0), timeZone: 'UTC' }).stalls.map((s) => s.line);
      assert.deepEqual(view, ['The health check of Alpha and Beta is late, the oldest since 1 Dec.']);
    } finally {
      store.close();
    }
  });

  it('the overdue procedure no queue works on reaches the inbox, never push or Telegram; no queue filters nothing (B-454-T03)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nerv-b454-'));
    const bot = await fakeBotApi(TOKEN);
    const store = new Store(join(dir, 'nerv.sqlite'));
    const channel = new TelegramChannel({
      api: new TelegramApi(TOKEN, bot.base),
      store,
      chatId: 5150,
      statePath: join(dir, 'telegram-state.json'),
      log: () => {},
    });
    try {
      await channel.start(40);
      const ledger = new StallLedger(store.db);
      const overdue = (repo: string) => ({
        key: `overdue:${repo}:audit`,
        kind: 'overdue' as const,
        repo,
        since: '2026-12-01',
        what: ['audit'],
      });
      let scan: StallScan = { stalls: [overdue('alpha'), overdue('beta')], unread: [] };
      const run = (repos: string[], now: Date) =>
        check(store, ledger, () => scan, now, {
          queueRepos: () => new Set(repos),
          record: async (m: string) => void store.addBrief(m, now, undefined, { inboxOnly: true }),
        });
      // B-454-T02: the pushed one waits the 30-minute window; the inbox-only one is written at once.
      const inbox = () => store.inbox() as { id: string; kind: string; message: string }[];
      assert.deepEqual(await run(['alpha'], at(0)), []);
      // B-454-T05: already in the inbox after the first check, not held by the window with the pushed one.
      assert.deepEqual(
        inbox()
          .filter((d) => d.kind === 'brief_inbox')
          .map((d) => d.message),
        ['Late:\n• Beta: health check late since 1 Dec.'],
        'the inbox-only notice is written at once',
      );
      assert.deepEqual(await run(['alpha'], at(30)), ['overdue:alpha:audit']);
      const kept = inbox().filter((d) => d.kind === 'brief_inbox');
      assert.deepEqual(
        kept.map((d) => d.message),
        ['Late:\n• Beta: health check late since 1 Dec.'],
      );
      assert.deepEqual(store.deliveryState(kept[0]!.id), {}, 'never queued for the phone');
      await until(() => bot.sent.length === 1);
      await wait(200);
      assert.deepEqual(bot.sent, ['Late:\n• Alpha: health check late since 1 Dec.']);
      // An empty set (no queue has open steps) filters nothing: every overdue procedure is said, as before B-454-T03.
      scan = { stalls: [overdue('gamma')], unread: [] };
      assert.deepEqual(await run([], at(40)), []);
      assert.deepEqual(await run([], at(70)), ['overdue:gamma:audit']);
      await until(() => bot.sent.length === 2);
      assert.equal(inbox().filter((d) => d.kind === 'brief_inbox').length, 1);
    } finally {
      await channel.stop();
      store.close();
      await bot.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a spell that clears before it was said sends no moving-again notice', async () => {
    const store = new Store(':memory:');
    try {
      const ledger = new StallLedger(store.db);
      let scan = idle;
      await check(store, ledger, () => scan, at(0));
      scan = { stalls: [], unread: [] };
      await check(store, ledger, () => scan, at(5));
      assert.deepEqual(briefs(store), []);
    } finally {
      store.close();
    }
  });

  it('quiet hours hold it unless a night queue runs now; other stalls stay held', async () => {
    const store = new Store(':memory:');
    try {
      const ledger = new StallLedger(store.db);
      const scan = () => ({ stalls: [idle.stalls[0]!, noLander], unread: [] });
      const quiet = () => true;
      assert.deepEqual(await check(store, ledger, scan, at(0), { quiet, nightCovers: () => false }), []);
      assert.deepEqual(await check(store, ledger, scan, at(60), { quiet, nightCovers: () => false }), []);
      assert.deepEqual(await check(store, ledger, scan, at(61), { quiet, nightCovers: () => true }), ['idle']);
      assert.equal(briefs(store).length, 1);
    } finally {
      store.close();
    }
  });

  it("no idle notice beside a queue's stuck card (B-435-T04) for the same cause", async () => {
    const store = new Store(':memory:');
    try {
      const ledger = new StallLedger(store.db);
      assert.deepEqual(await check(store, ledger, () => idle, at(0), { stuckCard: () => true }), []);
      assert.deepEqual(await check(store, ledger, () => idle, at(30), { stuckCard: () => true }), []);
      assert.deepEqual(ledger.open(), []);
      assert.deepEqual(briefs(store), []);
    } finally {
      store.close();
    }
  });
});

// B-454-T02 (owner 2026-12-18, 'aoba is spamming'): in the day, stalls falling due within STALL_BATCH_MINUTES (30) of
// the first are held and said together in one message; one that cleared and came back inside the window is not said
// again; a night queue's cover keeps today's behaviour. The window is 30 minutes here, written out on purpose.
describe('stalls falling due close together are said in one message (B-454-T02)', () => {
  const overdue = (kind: string): StallScan['stalls'][number] => ({
    key: `overdue:alpha:${kind}`,
    kind: 'overdue',
    repo: 'alpha',
    since: '2026-12-01',
    what: [kind],
  });
  const check = (store: Store, ledger: StallLedger, scan: StallScan, now: Date, extra = {}) =>
    checkStalls({
      ledger,
      scan: async () => scan,
      notify: async (m) => void store.addBrief(m, now),
      language: 'en',
      timeZone: 'UTC',
      now,
      ...extra,
    });

  it('in the day the first due stall waits 30 minutes for the others, then all go out together', async () => {
    const store = new Store(':memory:');
    try {
      const ledger = new StallLedger(store.db);
      const audit = overdue('audit');
      const review = overdue('rule-review');
      assert.deepEqual(await check(store, ledger, { stalls: [audit], unread: [] }, at(0)), [], 'held for the window');
      assert.deepEqual(await check(store, ledger, { stalls: [audit, review], unread: [] }, at(10)), []);
      assert.deepEqual(await check(store, ledger, { stalls: [audit, review], unread: [] }, at(29)), []);
      assert.deepEqual(briefs(store), []);
      assert.deepEqual(await check(store, ledger, { stalls: [audit, review], unread: [] }, at(30)), [
        'overdue:alpha:audit',
        'overdue:alpha:rule-review',
      ]);
      assert.deepEqual(briefs(store), [
        'Late:\n• Alpha: health check late since 1 Dec.\n• Alpha: review of the rules late since 1 Dec.',
      ]);
    } finally {
      store.close();
    }
  });

  it('a stall that was said, cleared and came back inside the window is not said again', async () => {
    const store = new Store(':memory:');
    try {
      const ledger = new StallLedger(store.db);
      const audit = { stalls: [overdue('audit')], unread: [] };
      await check(store, ledger, audit, at(0));
      assert.deepEqual(await check(store, ledger, audit, at(30)), ['overdue:alpha:audit']);
      await check(store, ledger, { stalls: [], unread: [] }, at(35));
      await check(store, ledger, audit, at(40));
      assert.deepEqual(await check(store, ledger, audit, at(70)), [], 'back within 30 minutes of being said');
      assert.equal(briefs(store).length, 1);
    } finally {
      store.close();
    }
  });

  it('B-441-T19: a said idle stall that clears, returns inside the window and clears again tells moving again once', async () => {
    const store = new Store(':memory:');
    try {
      const ledger = new StallLedger(store.db);
      const none = { stalls: [], unread: [] };
      await check(store, ledger, idle, at(0));
      assert.deepEqual(await check(store, ledger, idle, at(60)), ['idle']);
      await check(store, ledger, none, at(65));
      assert.equal(briefs(store).length, 2, 'the stall notice and one moving-again notice');
      await check(store, ledger, idle, at(70));
      await check(store, ledger, none, at(80));
      assert.equal(briefs(store).length, 2, 'no second moving-again without a stall notice of its own');
    } finally {
      store.close();
    }
  });

  it('B-441-T19: also when the returned stall clears after the window; one that cleared unheard at night is told', async () => {
    const none = { stalls: [], unread: [] };
    for (const night of [false, true]) {
      const store = new Store(':memory:');
      try {
        const ledger = new StallLedger(store.db);
        await check(store, ledger, idle, at(0));
        await check(store, ledger, idle, at(60));
        await check(store, ledger, none, at(65), { quiet: () => night });
        assert.equal(briefs(store).length, night ? 1 : 2);
        await check(store, ledger, idle, at(70), { quiet: () => night });
        await check(store, ledger, none, at(100));
        assert.equal(briefs(store).length, 2, 'one stall notice, one moving-again notice');
      } finally {
        store.close();
      }
    }
  });

  it("a night queue's cover keeps today's behaviour: said at the first check it is due, one by one", async () => {
    const store = new Store(':memory:');
    try {
      const ledger = new StallLedger(store.db);
      const night = { quiet: () => true, nightCovers: () => true };
      const queue = (since: Date): StallScan['stalls'][number] => ({
        key: 'queue:1',
        kind: 'queue',
        since: since.toISOString(),
        what: [],
      });
      const idleQueue = (since: Date): StallScan['stalls'][number] => ({
        key: 'idle:queue:2',
        kind: 'idle',
        since: since.toISOString(),
        what: ['no batch', 'waits'],
      });
      assert.deepEqual(await check(store, ledger, { stalls: [queue(at(-60))], unread: [] }, at(0), night), ['queue:1']);
      const both = { stalls: [queue(at(-60)), idleQueue(at(-70))], unread: [] };
      assert.deepEqual(await check(store, ledger, both, at(5), night), ['idle:queue:2']);
      assert.equal(briefs(store).length, 2);
    } finally {
      store.close();
    }
  });

  it('stalls held through quiet hours are said at the first check after they end, not 30 minutes later', async () => {
    const store = new Store(':memory:');
    try {
      const ledger = new StallLedger(store.db);
      // Quiet hours end at at(240); the stall was already due overnight.
      const quiet = { quiet: (now: Date) => now < at(240) };
      const audit = { stalls: [overdue('audit')], unread: [] };
      assert.deepEqual(await check(store, ledger, audit, at(0), quiet), [], 'quiet: held');
      assert.deepEqual(await check(store, ledger, audit, at(230), quiet), [], 'still quiet');
      assert.deepEqual(await check(store, ledger, audit, at(240), quiet), ['overdue:alpha:audit'], 'quiet over: said');
      assert.equal(briefs(store).length, 1);
      // Back in the day: a stall falling due later waits for the window again.
      const both = { stalls: [overdue('audit'), overdue('rule-review')], unread: [] };
      assert.deepEqual(await check(store, ledger, both, at(250), quiet), [], 'day: held for the window');
    } finally {
      store.close();
    }
  });
});

describe('StallLedger.sync (F-191-T01)', () => {
  it('an unread key keeps only that key; an unread prefix keeps the keys under it', () => {
    const store = new Store(':memory:');
    try {
      const ledger = new StallLedger(store.db);
      const now = new Date();
      const stall = (key: string) => ({ key, kind: 'no-lander' as const, what: ['#1'] });
      ledger.sync({ stalls: [stall('no-lander:nerv'), stall('no-lander:nerv-x')], unread: [] }, now);
      ledger.sync({ stalls: [], unread: ['no-lander:nerv'] }, now);
      assert.deepEqual(
        ledger.open().map((r) => r.key),
        ['no-lander:nerv'],
      );
      ledger.sync({ stalls: [stall('no-lander:nerv-x')], unread: [] }, now);
      ledger.sync({ stalls: [], unread: ['no-lander:'] }, now);
      assert.deepEqual(
        ledger.open().map((r) => r.key),
        ['no-lander:nerv-x'],
      );
    } finally {
      store.close();
    }
  });
});

describe('the readers (F-191-T01)', () => {
  const ok = { __typename: 'CheckRun', name: 'check', status: 'COMPLETED', conclusion: 'SUCCESS' };
  const pr = (number: number, over: Record<string, unknown> = {}) => ({
    number,
    state: 'OPEN',
    isDraft: false,
    isCrossRepository: false,
    mergeable: 'MERGEABLE',
    mergeStateStatus: 'CLEAN',
    headRefOid: 'a'.repeat(40),
    headRefName: `feat/${number}`,
    statusCheckRollup: [ok],
    ...over,
  });

  it('greenPrs keeps the green PRs that are not merge trains, and throws when gh fails', async () => {
    let args: string[] = [];
    const list = [
      pr(1),
      pr(2, { isDraft: true }),
      pr(3, { statusCheckRollup: [{ ...ok, conclusion: 'FAILURE' }] }),
      pr(4, { headRefName: 'train/1-5' }),
      pr(5, { mergeable: 'CONFLICTING' }),
      pr(6),
    ];
    assert.deepEqual(
      await greenPrs('alpha', (a) => {
        args = a;
        return JSON.stringify(list);
      }),
      [1, 6],
    );
    assert.deepEqual(args.slice(0, 4), ['pr', 'list', '--repo', 'voidbrain/alpha']);
    await assert.rejects(greenPrs('alpha', () => 'nope'));
    await assert.rejects(
      greenPrs('alpha', () => {
        throw new Error('gh failed');
      }),
    );
  });

  it('landerHeld reads the lander lock of either name and holds while its process lives', () => {
    const dir = mkdtempSync(join(tmpdir(), 'nerv-lander-lock-'));
    mkdirSync(dir, { recursive: true });
    const alive = (pid: number) => pid === 41;
    assert.equal(landerHeld('alpha', dir, alive), false);
    writeFileSync(join(dir, 'voidbrain@alpha.lock'), JSON.stringify({ pid: 42 }));
    assert.equal(landerHeld('alpha', dir, alive), false, 'a lock left by a process that ended');
    writeFileSync(join(dir, 'voidbrain-alpha.lock'), JSON.stringify({ pid: 41 }));
    assert.equal(landerHeld('alpha', dir, alive), true);
    writeFileSync(join(dir, 'voidbrain@gamma.lock'), JSON.stringify({ pid: 41 }));
    assert.equal(landerHeld('Gamma', dir, alive), true, 'the tool lowercases the repository in the lock name');
    writeFileSync(join(dir, 'voidbrain@beta.lock'), 'not json');
    assert.equal(
      landerHeld('beta', dir, () => true),
      false,
    );
  });

  it('landCards names the PRs whose Land or Add to train card waits on the owner', () => {
    const store = new Store(':memory:');
    try {
      const sortie = store.ledger.openSortie('owner', 'Neutral landing', 'trusted');
      const propose = (tool: string, pr: number) =>
        store.ledger.propose(sortie, { tool, args: { repo: 'alpha', pr, head: 'a'.repeat(40) }, stage: 'production' });
      propose('github.land_pr', 7);
      propose('github.train_add', 8);
      propose('github.update_branch', 9);
      const decided = propose('github.land_pr', 10);
      store.decide(decided.approvalId!, 'reject', 'api');
      assert.deepEqual([...landCards(store.db, new Date())].sort(), ['alpha#7', 'alpha#8']);
      // A card that cannot be read is skipped, never a failed check.
      store.db.exec(`UPDATE approvals SET card='not json' WHERE card LIKE '%"pr":7,%'`);
      assert.deepEqual([...landCards(store.db, new Date())], ['alpha#8']);
      assert.deepEqual([...landCards(store.db, new Date(Date.now() + 86_400_000))], [], 'expired cards wait no more');
    } finally {
      store.close();
    }
  });
});

describe('readStallInput (F-191-T01)', () => {
  type Graph = Awaited<ReturnType<StallSources['graph']>>;
  const graph = { state: 'ready', graph: { repos: [{ id: 'alpha' }, { id: 'beta' }], nodes: [] } } as unknown as Graph;
  const sources = (store: Store, over: Partial<StallSources> = {}): StallSources => ({
    db: store.db,
    graph: async () => graph,
    jobs: async () => [],
    health: async () => ({ state: 'ready', projects: [] }),
    queueAgents: () => [],
    settings: () => ({}),
    allowlist: () => ['alpha', 'gamma'],
    green: async () => [3],
    lockDir: mkdtempSync(join(tmpdir(), 'nerv-no-locks-')),
    alive: () => false,
    ...over,
  });

  it('reads green PRs only in solution repositories of the allowlist; NERV landings hold their repository', async () => {
    const store = new Store(':memory:');
    try {
      const input = await readStallInput(sources(store), new Date(), 'UTC');
      assert.deepEqual([...(input.green ?? [])], [['alpha', [3]]]);
      assert.deepEqual([...input.landers], []);
      assert.deepEqual(input.nodes, []);
      store.db.exec(
        "CREATE TABLE IF NOT EXISTS landings(repo TEXT, state TEXT); INSERT INTO landings VALUES('alpha','waiting')",
      );
      assert.deepEqual([...(await readStallInput(sources(store), new Date(), 'UTC')).landers], ['alpha']);
      // A landing NERV reported not landed has told the owner already: that PR is not said again.
      store.db.exec(
        'DROP TABLE landings; CREATE TABLE landings(id INTEGER PRIMARY KEY, repo TEXT, pr INTEGER, state TEXT); ' +
          "INSERT INTO landings(repo,pr,state) VALUES('alpha',3,'merged'),('alpha',3,'failed'),('alpha',4,'failed'),('alpha',4,'waiting')",
      );
      const said = await readStallInput(sources(store), new Date(), 'UTC');
      assert.deepEqual([...said.landCards], ['alpha#3']);
    } finally {
      store.close();
    }
  });

  it("B-653: while GitHub's limit is short no pull request is asked for, and a refusal ends the round", async () => {
    const store = new Store(':memory:');
    try {
      const asked: string[] = [];
      const two: Partial<StallSources> = {
        allowlist: () => ['alpha', 'beta'],
        log: () => {},
      };
      const read = (over: Partial<StallSources>) =>
        readStallInput(sources(store, { ...two, ...over }), new Date(), 'UTC');
      const green = async (repo: string) => {
        asked.push(repo);
        return [3];
      };
      const short = await read({ green, spare: async () => false });
      assert.deepEqual(
        [...(short.green ?? [])],
        [
          ['alpha', null],
          ['beta', null],
        ],
        'unread, so its notices stay',
      );
      assert.equal(asked.length, 0);
      const refused = await read({
        spare: async () => true,
        green: async (repo) => {
          asked.push(repo);
          throw Object.assign(new Error('Command failed'), { stderr: 'GraphQL: API rate limit already exceeded' });
        },
      });
      assert.deepEqual(asked, ['alpha'], 'the next one would be refused as well');
      assert.deepEqual(
        [...(refused.green ?? [])],
        [
          ['alpha', null],
          ['beta', null],
        ],
      );
    } finally {
      store.close();
    }
  });

  it('a source that fails is unread, never an empty answer', async () => {
    const store = new Store(':memory:');
    try {
      const fail = async () => {
        throw new Error('down');
      };
      const noJobs = await readStallInput(sources(store, { jobs: fail }), new Date(), 'UTC');
      assert.equal(noJobs.nodes, null, 'without the jobs, idle cannot be told');
      const noGraph = await readStallInput(sources(store, { graph: fail }), new Date(), 'UTC');
      assert.equal(noGraph.nodes, null);
      assert.equal(noGraph.green, null, 'no graph: the repositories are unknown, every no-lander notice stays');
      const noGh = await readStallInput(sources(store, { green: fail }), new Date(), 'UTC');
      assert.deepEqual([...(noGh.green ?? [])], [['alpha', null]]);
      const noHealth = await readStallInput(sources(store, { health: fail }), new Date(), 'UTC');
      assert.equal(noHealth.health, null);
    } finally {
      store.close();
    }
  });
});

describe('Runtime.checkStalls (F-191-T01)', () => {
  it(
    'the service reads its sources and writes one owner notice into the inbox once a stall is due',
    { timeout: 30_000 },
    async () => {
      const { Runtime } = await import('../src/runtime.ts');
      const home = mkdtempSync(join(tmpdir(), 'nerv-stalls-'));
      writeFileSync(
        join(home, 'config.json'),
        JSON.stringify({
          timeZone: 'UTC',
          // NERV's quiet hours (the watch's), from 10:30 to 12:00: the notice due at 11:00 waits for 12:00.
          watch: { triggers: [], quietHours: { from: '10:30', until: '12:00' } },
          models: { local: { baseUrl: 'http://127.0.0.1:9', model: 'm' }, roles: { misato: { route: 'local' } } },
        }),
      );
      const r = new Runtime(join(home, 'nerv.sqlite'), undefined, home);
      await r.ready();
      type Graph = Awaited<ReturnType<typeof r.liveIndexGraph>>;
      const step = { id: 'alpha:S01', kind: 'step', state: 'available', status: 'planned', prs: [], claim: null };
      r.liveIndexGraph = async () =>
        ({ state: 'ready', graph: { repos: [{ id: 'alpha' }], nodes: [step] } }) as unknown as Graph;
      r.codingJobList = async () => [];
      r.liveIndexHealth = async () => ({ state: 'ready', projects: [] });
      try {
        assert.deepEqual(await r.checkStalls(T0), []);
        assert.deepEqual(await r.checkStalls(at(120)), []);
        assert.deepEqual(await r.checkStalls(at(180)), ['idle']);
        assert.deepEqual(await r.checkStalls(at(185)), []);
        const db = new DatabaseSync(join(home, 'nerv.sqlite'));
        const rows = db.prepare("SELECT message FROM deliveries WHERE kind='brief'").all() as { message: string }[];
        db.close();
        assert.deepEqual(
          rows.map((x) => x.message),
          ['Nothing is moving:\n• No agent running since today 09:00: 1 ready step waits (alpha:S01).'],
        );
      } finally {
        await r.close();
        rmSync(home, { recursive: true, force: true });
      }
    },
  );
});

describe('Runtime.checkStalls reads the updater status (B-441-T10)', () => {
  it(
    'a self-update silent past UPDATER_SILENCE_MS reaches the inbox as one uncertain-update notice',
    { timeout: 30_000 },
    async () => {
      const { Runtime } = await import('../src/runtime.ts');
      const { UPDATER_SILENCE_MS, UPDATER_STATUS } = await import('../src/updater-status.ts');
      const home = mkdtempSync(join(tmpdir(), 'nerv-stalls-update-'));
      writeFileSync(
        join(home, 'config.json'),
        JSON.stringify({
          timeZone: 'UTC',
          watch: { triggers: [] },
          models: { local: { baseUrl: 'http://127.0.0.1:9', model: 'm' }, roles: { misato: { route: 'local' } } },
        }),
      );
      const now = new Date();
      const at = new Date(now.getTime() - UPDATER_SILENCE_MS - 60_000).toISOString();
      writeFileSync(
        join(home, UPDATER_STATUS),
        JSON.stringify({
          version: 1,
          state: 'running',
          channel: 'main',
          revision: 'abc1234',
          startedAt: at,
          at,
          step: 'Stopping the service',
          reasons: [],
          recovery: [],
        }),
      );
      const r = new Runtime(join(home, 'nerv.sqlite'), undefined, home);
      await r.ready();
      type Graph = Awaited<ReturnType<typeof r.liveIndexGraph>>;
      r.liveIndexGraph = async () =>
        ({ state: 'ready', graph: { repos: [{ id: 'alpha' }], nodes: [] } }) as unknown as Graph;
      r.codingJobList = async () => [];
      r.liveIndexHealth = async () => ({ state: 'ready', projects: [] });
      try {
        assert.deepEqual(await r.checkStalls(now), ['update:uncertain']);
        const db = new DatabaseSync(join(home, 'nerv.sqlite'));
        const rows = db.prepare("SELECT message FROM deliveries WHERE kind='brief'").all() as { message: string }[];
        db.close();
        assert.equal(rows.length, 1);
        assert.match(rows[0]!.message, /self-update is uncertain since/);
        assert.match(rows[0]!.message, /Stopping the service/);
        assert.match(rows[0]!.message, /tail -n 50 ~\/\.nerv\/updater\.log/);
      } finally {
        await r.close();
        rmSync(home, { recursive: true, force: true });
      }
    },
  );
});

describe('F-191-T17: only the active main base checks and says stalls', () => {
  it(
    'the join: the coordinator state and lease decide whether the service reads its sources and says a stall',
    { timeout: 30_000 },
    async () => {
      const { Runtime } = await import('../src/runtime.ts');
      const { coordinatorChannelAuthority } = await import('../src/coordinator-serve.ts');
      const { COORDINATOR_STATE_SCHEMA } = await import('../src/coordinator-snapshot.ts');
      const home = mkdtempSync(join(tmpdir(), 'nerv-stalls-main-'));
      writeFileSync(
        join(home, 'config.json'),
        JSON.stringify({
          timeZone: 'UTC',
          base: { id: 'NERV-01', name: 'Fixture' },
          watch: { triggers: [] },
          models: { local: { baseUrl: 'http://127.0.0.1:9', model: 'm' }, roles: { misato: { route: 'local' } } },
        }),
      );
      const r = new Runtime(join(home, 'nerv.sqlite'), undefined, home);
      await r.ready();
      type Graph = Awaited<ReturnType<typeof r.liveIndexGraph>>;
      const step = { id: 'alpha:S01', kind: 'step', state: 'available', status: 'planned', prs: [], claim: null };
      let reads = 0;
      r.liveIndexGraph = async () => {
        reads++;
        return { state: 'ready', graph: { repos: [{ id: 'alpha' }], nodes: [step] } } as unknown as Graph;
      };
      r.codingJobList = async () => [];
      r.liveIndexHealth = async () => ({ state: 'ready', projects: [] });
      const db = new DatabaseSync(join(home, 'nerv.sqlite'));
      db.exec(COORDINATOR_STATE_SCHEMA);
      const state = (mode: string, leaseExpiresAt: number) =>
        db
          .prepare(
            `INSERT INTO coordinator_state(id, coordinator_epoch, coordinator_fence, replication_mode, head_seq, state_digest, lease_expires_at)
             VALUES (1, 2, 3, ?, 7, 'digest-7', ?)
             ON CONFLICT(id) DO UPDATE SET replication_mode = excluded.replication_mode, lease_expires_at = excluded.lease_expires_at`,
          )
          .run(mode, leaseExpiresAt);
      try {
        r.startStallWatch(
          coordinatorChannelAuthority({
            home,
            databasePath: join(home, 'nerv.sqlite'),
            baseId: 'NERV-01',
            root: undefined,
          }),
          3_600_000,
        );
        // The active main under a live lease: it checks.
        state('active', Date.now() + 50_000);
        assert.deepEqual(await r.checkStalls(T0), []);
        assert.equal(reads, 1);
        // Fenced, and active with a lease that passed: no check, nothing said, though the idle stall is due.
        state('fenced', Date.now() + 50_000);
        assert.deepEqual(await r.checkStalls(at(180)), []);
        state('active', Date.now() - 1_000);
        assert.deepEqual(await r.checkStalls(at(181)), []);
        assert.equal(reads, 1, 'a base that is not the active main reads no source');
        // Active again: the due stall is said once.
        state('active', Date.now() + 50_000);
        assert.deepEqual(await r.checkStalls(at(182)), ['idle']);
        const rows = db.prepare("SELECT message FROM deliveries WHERE kind='brief'").all() as { message: string }[];
        assert.equal(rows.length, 1);
      } finally {
        db.close();
        await r.close();
        rmSync(home, { recursive: true, force: true });
      }
    },
  );

  it(
    'a base keeping a standby store, with no coordinator state of its own, says nothing',
    { timeout: 30_000 },
    async () => {
      const { Runtime } = await import('../src/runtime.ts');
      const { coordinatorChannelAuthority } = await import('../src/coordinator-serve.ts');
      const { STANDBY_DB_FILE } = await import('../src/coordinator-relocation.ts');
      const home = mkdtempSync(join(tmpdir(), 'nerv-stalls-standby-'));
      writeFileSync(
        join(home, 'config.json'),
        JSON.stringify({
          timeZone: 'UTC',
          base: { id: 'NERV-02', name: 'Fixture' },
          watch: { triggers: [] },
          models: { local: { baseUrl: 'http://127.0.0.1:9', model: 'm' }, roles: { misato: { route: 'local' } } },
        }),
      );
      writeFileSync(join(home, STANDBY_DB_FILE), '');
      const r = new Runtime(join(home, 'nerv.sqlite'), undefined, home);
      await r.ready();
      let reads = 0;
      r.liveIndexGraph = async () => {
        reads++;
        throw new Error('not read');
      };
      try {
        r.startStallWatch(
          coordinatorChannelAuthority({
            home,
            databasePath: join(home, 'nerv.sqlite'),
            baseId: 'NERV-02',
            root: undefined,
          }),
          3_600_000,
        );
        assert.deepEqual(await r.checkStalls(at(180)), []);
        assert.equal(reads, 0);
      } finally {
        await r.close();
        rmSync(home, { recursive: true, force: true });
      }
    },
  );
});

describe('F-191-T17 review: a base with no coordinator state of its own', () => {
  it(
    'says stalls when it is the only base, and nothing while another base is the main one and online',
    { timeout: 30_000 },
    async () => {
      const { Runtime } = await import('../src/runtime.ts');
      const { coordinatorChannelAuthority } = await import('../src/coordinator-serve.ts');
      const home = mkdtempSync(join(tmpdir(), 'nerv-stalls-other-'));
      writeFileSync(
        join(home, 'config.json'),
        JSON.stringify({
          timeZone: 'UTC',
          base: { id: 'NERV-03', name: 'Fixture' },
          watch: { triggers: [] },
          models: { local: { baseUrl: 'http://127.0.0.1:9', model: 'm' }, roles: { misato: { route: 'local' } } },
        }),
      );
      const r = new Runtime(join(home, 'nerv.sqlite'), undefined, home);
      await r.ready();
      type Graph = Awaited<ReturnType<typeof r.liveIndexGraph>>;
      const step = { id: 'alpha:S01', kind: 'step', state: 'available', status: 'planned', prs: [], claim: null };
      let reads = 0;
      r.liveIndexGraph = async () => {
        reads++;
        return { state: 'ready', graph: { repos: [{ id: 'alpha' }], nodes: [step] } } as unknown as Graph;
      };
      r.codingJobList = async () => [];
      r.liveIndexHealth = async () => ({ state: 'ready', projects: [] });
      let main: { baseId: string; self: boolean; online: boolean } | undefined = {
        baseId: 'NERV-01',
        self: false,
        online: true,
      };
      r.mainBase = async () => main;
      try {
        r.startStallWatch(
          coordinatorChannelAuthority({
            home,
            databasePath: join(home, 'nerv.sqlite'),
            baseId: 'NERV-03',
            root: undefined,
          }),
          3_600_000,
        );
        assert.deepEqual(await r.checkStalls(at(180)), []);
        assert.equal(reads, 0, 'another online main: no source read');
        main = undefined;
        assert.deepEqual(await r.checkStalls(T0), []);
        assert.deepEqual(await r.checkStalls(at(180)), ['idle'], 'the only base says its stalls');
      } finally {
        await r.close();
        rmSync(home, { recursive: true, force: true });
      }
    },
  );
});

describe('Your turn reads the stalls said (F-191-T16)', () => {
  it('stallsView lists only the stalls said, oldest first, in the language asked', async () => {
    const store = new Store(':memory:');
    try {
      const ledger = new StallLedger(store.db);
      const scan: StallScan = {
        stalls: [
          { key: 'idle', kind: 'idle', what: ['alpha:S01'] },
          { key: 'no-lander:beta', kind: 'no-lander', repo: 'beta', what: ['#7', '#9'] },
        ],
        unread: [],
      };
      const run = (now: Date) =>
        checkStalls({
          ledger,
          scan: async () => scan,
          notify: async () => undefined,
          language: 'en',
          timeZone: 'UTC',
          now,
        });
      await run(at(0));
      // The idle notice is due after 1 h (B-454-T04), the lander one after 30 min: only what was said is listed.
      // B-454-T02 (requirement changed): the due lander stall is held in the 30-minute batch window, so not listed yet.
      await run(at(30));
      assert.deepEqual(stallsView(ledger, 'en', { now: at(30), timeZone: 'UTC' }), { stalls: [] });
      await run(at(120));
      assert.deepEqual(stallsView(ledger, 'it', { now: at(120), timeZone: 'UTC' }), {
        stalls: [
          { key: 'idle', line: 'Nessun agente al lavoro da oggi 09:00: 1 passo pronto aspetta (alpha:S01).' },
          { key: 'no-lander:beta', line: 'Beta: 2 PR verdi aspettano un lander da oggi 09:00 (#7, #9).' },
        ],
      });
    } finally {
      store.close();
    }
  });

  it(
    'GET /api/stalls answers what the service said, in the page language, and drops it once it clears',
    { timeout: 30_000 },
    async () => {
      const { Runtime } = await import('../src/runtime.ts');
      const home = mkdtempSync(join(tmpdir(), 'nerv-stalls-route-'));
      writeFileSync(
        join(home, 'config.json'),
        JSON.stringify({
          timeZone: 'UTC',
          models: { local: { baseUrl: 'http://127.0.0.1:9', model: 'm' }, roles: { misato: { route: 'local' } } },
        }),
      );
      const r = new Runtime(join(home, 'nerv.sqlite'), undefined, home);
      await r.ready();
      type Graph = Awaited<ReturnType<typeof r.liveIndexGraph>>;
      let state = 'available';
      r.liveIndexGraph = async () =>
        ({
          state: 'ready',
          graph: {
            repos: [{ id: 'alpha' }],
            nodes: [{ id: 'alpha:S01', kind: 'step', state, status: 'planned', prs: [], claim: null }],
          },
        }) as unknown as Graph;
      r.codingJobList = async () => [];
      r.liveIndexHealth = async () => ({ state: 'ready', projects: [] });
      const token = 'r'.repeat(32);
      const api = makeServer(r, token, { language: 'en', timeZone: 'UTC' });
      await new Promise<void>((done) => api.listen(0, '127.0.0.1', () => done()));
      const origin = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;
      const get = async (query: string) => {
        const res = await fetch(`${origin}/api/stalls${query}`, { headers: { authorization: 'Bearer ' + token } });
        return { status: res.status, data: (await res.json()) as { stalls?: { key: string; line: string }[] } };
      };
      try {
        await r.checkStalls(T0);
        // Found but not yet due: not said, so not listed.
        assert.deepEqual((await get('?language=en')).data, { stalls: [] });
        await r.checkStalls(at(120));
        const en = await get('?language=en');
        assert.equal(en.status, 200);
        assert.deepEqual(
          en.data.stalls?.map((s) => s.key),
          ['idle'],
        );
        assert.match(en.data.stalls![0]!.line, /^No agent running since .+: 1 ready step waits \(alpha:S01\)\.$/);
        const it = await get('?language=it');
        assert.match(
          it.data.stalls![0]!.line,
          /^Nessun agente al lavoro da .+: 1 passo pronto aspetta \(alpha:S01\)\.$/,
        );
        assert.equal((await get('?language=fr')).status, 400);
        assert.equal((await get('')).status, 400);
        // The step is taken: the next check clears the stall and the next read no longer lists it.
        state = 'done';
        await r.checkStalls(at(125));
        assert.deepEqual((await get('?language=en')).data, { stalls: [] });
      } finally {
        await new Promise<void>((done) => {
          api.close(() => done());
          api.closeAllConnections();
        });
        await r.close();
        rmSync(home, { recursive: true, force: true });
      }
    },
  );
});
