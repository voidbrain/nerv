// F-268-T07 (owner 2026-12-23, "OK but i can override"): at 90% of a subscription's five-hour window its queues start
// nothing new; "Go on anyway" lifts it for one queue until the window renews, only from the owner's page or phone session. Invented
// readings in a throwaway store; no provider is asked.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { RpcFault, SETTING_CHANGED } from '../src/rpc.ts';
import { Runtime } from '../src/runtime.ts';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';
import type { AllowanceBucket, AllowanceSnapshot } from '../src/usage-allowance.ts';
import { AGY_USAGE_FILE } from '../src/agy-usage.ts';
import { tryRunCliCommand, type CliCommandContext } from '../src/cli-commands.ts';
import { limitName, sessionLimits, sessionLimitsText, subscriptionOf, windowUse } from '../src/window-hold.ts';
import { ownerSession } from './fixtures/owner-session.ts';

const HOUR = 3_600_000;
const NOW = Date.parse('2030-01-08T09:00:00.000Z');
const iso = (ms: number) => new Date(ms).toISOString();
const session = (usedPercent: number, resetsAt: string | null): AllowanceBucket => ({
  bucket: 'five_hour',
  usedPercent,
  windowMinutes: 300,
  resetsAt,
});
const week = (usedPercent: number, resetsAt: string | null): AllowanceBucket => ({
  bucket: 'seven_day',
  usedPercent,
  windowMinutes: 10080,
  resetsAt,
});
const reading = (buckets: AllowanceBucket[], observedAt = iso(NOW), provider = 'claude'): AllowanceSnapshot => ({
  provider,
  observedAt,
  buckets,
});

describe('F-268-T07 the rule', () => {
  const until = iso(NOW + 3 * HOUR);

  it('holds from 90% of the five-hour window until it renews', () => {
    assert.deepEqual(windowUse('claude', [reading([session(90, until)])], NOW), {
      state: 'held',
      percent: 90,
      until,
      read: iso(NOW),
    });
    assert.deepEqual(windowUse('claude', [reading([session(89.9, until)])], NOW), { state: 'free' });
    assert.deepEqual(windowUse('claude', [reading([session(97, until)])], NOW + 3 * HOUR), { state: 'free' });
  });

  it('a reading with no reset holds for the length of its window', () => {
    const held = windowUse('claude', [reading([session(95, null)])], NOW);
    assert.deepEqual(held, { state: 'held', percent: 95, until: iso(NOW + 5 * HOUR), read: iso(NOW) });
  });

  // Review of #2546: a reset in March held the queues, and Go on anyway, until March.
  it('a reset further away than the window is long, or no time at all, ends with the window', () => {
    const read = iso(NOW - 4 * HOUR);
    for (const reset of [iso(NOW + 60 * 24 * HOUR), 'not a time'])
      assert.deepEqual(
        windowUse('claude', [reading([session(95, reset)], read)], NOW),
        { state: 'held', percent: 95, until: iso(NOW + HOUR), read },
        reset,
      );
  });

  it('a reading dated in the future is unread; a few minutes between two clocks are not', () => {
    const ahead = (ms: number) => windowUse('claude', [reading([session(95, until)], iso(NOW + ms))], NOW).state;
    assert.deepEqual([ahead(60_000), ahead(HOUR), ahead(60 * 24 * HOUR)], ['held', 'unread', 'unread']);
  });

  it('counts only this provider’s windows', () => {
    assert.deepEqual(windowUse('codex', [reading([session(95, until)])], NOW), { state: 'unread' });
    assert.deepEqual(windowUse('codex', [reading([week(95, iso(NOW + 48 * HOUR))])], NOW), { state: 'unread' });
  });

  // F-272-T11: the week holds like the five hours, at the same 90%.
  describe('F-272-T11 the weekly window', () => {
    const renews = iso(NOW + 48 * HOUR);
    const held = (percent: number, reset: string | null = renews) => ({
      state: 'held',
      percent,
      until: reset,
      read: iso(NOW),
      week: true,
    });

    it('holds from 90% of the week until it renews, with the five hours free or unread', () => {
      assert.deepEqual(windowUse('claude', [reading([session(10, until), week(90, renews)])], NOW), held(90));
      assert.deepEqual(windowUse('claude', [reading([week(95, renews)])], NOW), held(95));
      assert.deepEqual(windowUse('claude', [reading([session(10, until), week(89.9, renews)])], NOW), {
        state: 'free',
      });
      const soon = iso(NOW + 22 * HOUR);
      assert.deepEqual(windowUse('claude', [reading([session(10, until), week(97, soon)])], NOW + 23 * HOUR), {
        state: 'free',
      });
    });

    it('with both windows full, one hold ends with the week, so one Go on anyway lifts both', () => {
      assert.deepEqual(windowUse('claude', [reading([session(95, until), week(91, renews)])], NOW), held(91));
    });

    it('a week that is full holds this provider only, and an old reading holds nothing', () => {
      const full = reading([session(10, until), week(95, renews)]);
      assert.deepEqual(windowUse('codex', [full], NOW), { state: 'unread' });
      const old = reading([session(10, until), week(95, renews)], iso(NOW - 25 * HOUR));
      assert.deepEqual(windowUse('claude', [old], NOW), { state: 'unread' });
    });

    // Seen 2026-12-30: the account's readings name the week alone, and every review waited for a use that "cannot be read".
    it('F-192-T21: a reading that names the week alone is read: free under 90%, held from it', () => {
      assert.deepEqual(windowUse('claude', [reading([week(24, renews)])], NOW), { state: 'free', week: true });
      assert.deepEqual(windowUse('claude', [reading([week(90, renews)])], NOW), held(90));
      const old = reading([week(24, renews)], iso(NOW - 25 * HOUR));
      assert.deepEqual(windowUse('claude', [old], NOW), { state: 'unread' });
    });

    it('F-192-T21: a week beside a window that says no share, or of another length, does not speak for it', () => {
      const five = { bucket: 'five_hour', windowMinutes: 300, resetsAt: until };
      const silent = { ...reading([week(24, renews)]), unknown: [five] };
      assert.deepEqual(windowUse('claude', [silent], NOW), { state: 'unread' });
      const other = { bucket: 'other', usedPercent: 95, windowMinutes: null, resetsAt: until };
      assert.deepEqual(windowUse('claude', [reading([week(24, renews), other])], NOW), { state: 'unread' });
    });

    it('names the week, in English and Italian', () => {
      assert.equal(limitName('claude', { week: true }, 'en'), 'Claude’s weekly limit');
      assert.equal(limitName('codex', { week: true }, 'it'), 'limite settimanale di Codex');
    });
  });

  it('B-439-T10: an account whose only window is 30 days is held by that one, never beside a shorter one', () => {
    const renews = iso(NOW + 15 * 24 * HOUR);
    const month = (usedPercent: number) => ({
      bucket: 'default:primary',
      usedPercent,
      windowMinutes: 43_200,
      resetsAt: renews,
    });
    const use = (...buckets: AllowanceBucket[]) => windowUse('codex', [reading(buckets, iso(NOW), 'codex')], NOW);
    assert.deepEqual(use(month(11)), { state: 'free', month: true });
    assert.deepEqual(use(month(90)), { state: 'held', percent: 90, until: renews, read: iso(NOW), month: true });
    assert.deepEqual(use(month(95), { ...session(10, until), bucket: 'default:secondary' }), { state: 'free' });
    const week = { bucket: 'default:secondary', usedPercent: 95, windowMinutes: 10_080, resetsAt: until };
    // F-272-T11: a full week holds beside the month.
    assert.equal(use(month(10), week).state, 'held');
    assert.deepEqual(use(month(10), { ...week, usedPercent: 10 }), { state: 'unread' });
  });

  it('B-439-T10: another limit in the same reading, or a window with no length, does not hide the month', () => {
    const at = (bucket: string, windowMinutes: number | null, usedPercent = 0) => ({
      bucket,
      usedPercent,
      windowMinutes,
      resetsAt: until,
    });
    const month = at('default:primary', 43_200, 95);
    const use = (...buckets: AllowanceBucket[]) => windowUse('codex', [reading(buckets, iso(NOW), 'codex')], NOW).state;
    for (const other of [300, 10_080, null]) assert.equal(use(at('codex_other:primary', other), month), 'held');
    assert.equal(use(month, at('default:secondary', null)), 'held');
    assert.equal(use(at('codex_other:primary', 300, 95), at('default:primary', 300)), 'free', 'the default is the one');
  });

  it('no reading, or one over a day old, is unread', () => {
    assert.deepEqual(windowUse('claude', [], NOW), { state: 'unread' });
    const old = reading([session(95, iso(NOW - 24 * HOUR))], iso(NOW - 25 * HOUR));
    assert.deepEqual(windowUse('claude', [old], NOW), { state: 'unread' });
  });

  it('an API-key job, a local model and an agent with no reading are on no such window', () => {
    assert.deepEqual(['claude', 'codex', 'claude-sdk', 'opencode-local', 'antigravity'].map(subscriptionOf), [
      'claude',
      'codex',
      null,
      null,
      null,
    ]);
  });
});

// F-272-T02: what a session may do now, for both windows of each subscription.
describe('F-272-T02 the reading for a session', () => {
  const WEEK = 7 * 24 * HOUR;
  const READ = iso(NOW - 3 * 60_000);
  const week = (usedPercent: number, resetsAt: string | null): AllowanceBucket => ({
    bucket: 'seven_day',
    usedPercent,
    windowMinutes: 10_080,
    resetsAt,
  });
  const PROVIDERS = ['claude', 'codex', 'antigravity', 'antigravity-others'] as const;
  const limit = (snapshots: AllowanceSnapshot[], provider: string, window: string, now = NOW) => {
    const { say, percent, resetsAt, ageMinutes } = sessionLimits(snapshots, now).find(
      (l) => l.provider === provider && l.window === window,
    )!;
    return { say, percent, resetsAt, ageMinutes };
  };

  it('is free under 80%, slow from 80% and stop from 90%, for each window of each subscription', () => {
    const [soon, later] = [iso(NOW + 2 * HOUR), iso(NOW + 48 * HOUR)];
    for (const provider of PROVIDERS)
      for (const [used, say] of [
        [0, 'free'],
        [79.9, 'free'],
        [80, 'slow'],
        [89.9, 'slow'],
        [90, 'stop'],
        [100, 'stop'],
      ] as const) {
        const five = [reading([session(used, soon), week(10, later)], READ, provider)];
        assert.deepEqual(
          limit(five, provider, 'five-hour'),
          { say, percent: used, resetsAt: soon, ageMinutes: 3 },
          `${provider} ${used}`,
        );
        assert.equal(limit(five, provider, 'week').say, 'free', 'the other window has its own share');
        const seven = [reading([session(10, soon), week(used, later)], READ, provider)];
        assert.deepEqual(
          limit(seven, provider, 'week'),
          { say, percent: used, resetsAt: later, ageMinutes: 3 },
          `${provider} week ${used}`,
        );
        assert.equal(limit(seven, provider, 'five-hour').say, 'free');
      }
  });

  it('a window that renewed since the reading is free, its new share not known', () => {
    const past = [reading([session(97, iso(NOW - HOUR)), week(95, iso(NOW - 60_000))], iso(NOW - 2 * HOUR))];
    for (const window of ['five-hour', 'week'])
      assert.deepEqual(limit(past, 'claude', window), {
        say: 'free',
        percent: null,
        resetsAt: null,
        ageMinutes: 120,
      });
  });

  it('a week with no usable reset ends seven days after its reading', () => {
    for (const reset of [null, iso(NOW + 60 * 24 * HOUR)])
      assert.equal(limit([reading([week(95, reset)])], 'claude', 'week').resetsAt, iso(NOW + WEEK));
  });

  it('no reading, an old one, one from the future or one without the share is unknown, with its age', () => {
    const unknown = (ageMinutes: number | null) => ({ say: 'unknown', percent: null, resetsAt: null, ageMinutes });
    const full = [session(95, iso(NOW + HOUR)), week(95, iso(NOW + 48 * HOUR))];
    for (const window of ['five-hour', 'week']) {
      assert.deepEqual(limit([], 'claude', window), unknown(null));
      assert.deepEqual(limit([reading(full, iso(NOW - 25 * HOUR))], 'claude', window), unknown(25 * 60));
      assert.deepEqual(limit([reading(full, iso(NOW + HOUR))], 'claude', window), unknown(null));
    }
    assert.deepEqual(limit([reading([full[0]!])], 'claude', 'week'), unknown(0));
    const { bucket, windowMinutes, resetsAt } = full[1]!;
    const nameless = { ...reading([full[0]!], READ, 'antigravity'), unknown: [{ bucket, windowMinutes, resetsAt }] };
    assert.deepEqual(limit([nameless], 'antigravity', 'week'), unknown(3));
  });

  it('stops where the queues hold, on the same reading', () => {
    for (const used of [89.9, 90])
      for (const now of [NOW, NOW + 3 * HOUR, NOW + 25 * HOUR]) {
        const at = [reading([session(used, iso(NOW + 3 * HOUR))])];
        assert.equal(
          limit(at, 'claude', 'five-hour', now).say === 'stop',
          windowUse('claude', at, now).state === 'held',
        );
      }
  });

  it('says each in a line, and never rounds a share up to a limit it has not reached', () => {
    const text = sessionLimitsText(
      sessionLimits([reading([session(79.96, iso(NOW + 2 * HOUR)), week(93, iso(NOW + 48 * HOUR))], READ)], NOW),
    );
    assert.match(text, /^Claude, 5 hours: free \(79\.9% used, renews 2030-01-08 11:00 UTC, read 3 min ago\)$/m);
    assert.match(text, /^Claude, week: stop \(93% used, renews 2030-01-10 09:00 UTC, read 3 min ago\)$/m);
    assert.match(text, /^Codex, week: unknown \(no reading\)$/m);
    assert.match(text, /unknown: go on, and say so once/);
  });

  it('nerv session-limit read prints it from the stores behind the rings, writes nothing and names no account', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nerv-session-limit-'));
    const home = join(dir, 'home');
    const kept = process.env.NERV_WORK_USAGE_STORE;
    const said: string[] = [];
    const log = console.log;
    try {
      mkdirSync(home);
      mkdirSync(join(dir, 'allowances'));
      process.env.NERV_WORK_USAGE_STORE = dir;
      const at = Date.now();
      const both = (used: number) => [session(used, iso(at + HOUR)), week(used, iso(at + 48 * HOUR))];
      const secret = 'invented-account@example.com';
      writeFileSync(
        join(dir, 'allowances', 'b'.repeat(64) + '.json'),
        JSON.stringify({
          job: { title: secret },
          snapshot: { version: 1, account: secret, ...reading(both(85), iso(at)) },
        }),
      );
      writeFileSync(
        join(home, AGY_USAGE_FILE),
        JSON.stringify({ state: 'ok', account: secret, snapshots: [reading(both(91), iso(at), 'antigravity')] }),
      );
      console.log = (...line: unknown[]) => void said.push(line.join(' '));
      assert.equal(await tryRunCliCommand('session-limit', ['read'], home, {} as CliCommandContext), true);
      console.log = log;
      const text = said.join('\n');
      assert.match(text, /^Claude, 5 hours: slow \(85% used/m);
      assert.match(text, /^Antigravity \(Gemini\), week: stop \(91% used/m);
      assert.match(text, /^Codex, 5 hours: unknown \(no reading\)$/m);
      assert.ok(!text.includes('invented-account'));
      assert.deepEqual(readdirSync(home), [AGY_USAGE_FILE], 'no database is made');
    } finally {
      console.log = log;
      rmSync(dir, { recursive: true, force: true });
      if (kept === undefined) delete process.env.NERV_WORK_USAGE_STORE;
      else process.env.NERV_WORK_USAGE_STORE = kept;
    }
  });
});

describe('F-268-T07 Go on anyway', () => {
  const token = 'w'.repeat(32);
  let dir: string;
  let store: Store;
  let kept: string | undefined;
  const at = Date.now();
  const until = iso(at + 3 * HOUR);
  const HOLD = { percent: 93, until, read: iso(at) };
  const read = (percent: number) =>
    writeFileSync(
      join(dir, 'allowances', 'a'.repeat(64) + '.json'),
      JSON.stringify({ version: 1, ...reading([session(percent, until)], iso(at)) }),
    );
  beforeEach(() => {
    kept = process.env.NERV_WORK_USAGE_STORE;
    dir = mkdtempSync(join(tmpdir(), 'nerv-window-'));
    mkdirSync(join(dir, 'allowances'));
    process.env.NERV_WORK_USAGE_STORE = dir;
    store = new Store(':memory:');
    store.forecastSettings().save({ queues: 2 });
  });
  afterEach(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
    if (kept === undefined) delete process.env.NERV_WORK_USAGE_STORE;
    else process.env.NERV_WORK_USAGE_STORE = kept;
  });
  const rows = () =>
    (
      store.db
        .prepare(
          'SELECT x.args, a.decision, a.source FROM actions x JOIN approvals a ON a.action_id = x.id ORDER BY x.rowid',
        )
        .all() as { args: string; decision: string; source: string }[]
    ).map((r) => ({ ...r, args: JSON.parse(r.args) as unknown }));

  it('is written in the Ledger, holds until the window renews, is said once and can be taken back', () => {
    read(93);
    store.saveQueueGoOn({ queue: 1, provider: 'claude', on: true }, 'phone');
    assert.equal(store.queues().grants.goesOn(2, 'claude', HOLD, new Date(at)), false, 'only the queue pressed');
    assert.equal(store.queues().grants.goesOn(1, 'claude', HOLD, new Date(at)), true);
    assert.equal(store.queues().grants.goesOn(1, 'codex', HOLD, new Date(at)), false);
    assert.equal(
      store.queues().grants.goesOn(1, 'claude', HOLD, new Date(until)),
      false,
      'the next window has its own 90%',
    );
    store.saveQueueGoOn({ queue: 1, provider: 'claude', on: false }, 'page');
    assert.equal(store.queues().grants.goesOn(1, 'claude', HOLD, new Date(at)), false);
    assert.deepEqual(rows(), [
      { args: { queue: 1, provider: 'claude', until }, decision: 'approve', source: 'owner-setting:phone' },
      { args: { queue: 1, provider: 'claude', until: null }, decision: 'approve', source: 'owner-setting:page' },
    ]);
    const told = store.inboxPage(0, 20).items.map((i) => i.message);
    assert.equal(told.length, 2);
    // The inbox lists the oldest first.
    assert.match(told[0]!, /Q-01 goes on.*Claude.*until/);
    assert.match(told[1]!, /Q-01 stops again at 90% of Claude’s 5-hour limit/);
  });

  it('B-439-T10: names the 30-day limit of an account that has only that one', () => {
    const renews = iso(at + 15 * 24 * HOUR);
    const buckets = [{ bucket: 'default:primary', usedPercent: 93, windowMinutes: 43_200, resetsAt: renews }];
    writeFileSync(
      join(dir, 'allowances', 'a'.repeat(64) + '.json'),
      JSON.stringify({ version: 1, ...reading(buckets, iso(at), 'codex') }),
    );
    assert.equal(store.saveQueueGoOn({ queue: 1, provider: 'codex', on: true }, 'page').until, renews);
    store.saveQueueGoOn({ queue: 1, provider: 'codex', on: false }, 'page');
    const told = store.inboxPage(0, 20).items.map((i) => i.message);
    assert.match(told[0]!, /Q-01 goes on past 90% of Codex’s 30-day limit until/);
    assert.match(told[1]!, /Q-01 stops again at 90% of Codex’s 30-day limit/);
  });

  // Review of #2546: only the press's end was checked, so it opened the window that began early too.
  it('counts only for the window it was pressed for, a few minutes apart at most', () => {
    read(93);
    store.saveQueueGoOn({ queue: 1, provider: 'claude', on: true }, 'page');
    const { grants } = store.queues();
    const goes = (end: number) => grants.goesOn(1, 'claude', { ...HOLD, until: iso(end) }, new Date(at));
    const end = at + 3 * HOUR;
    assert.deepEqual([end - HOUR, end, end + 60_000, end + 6 * 60_000, end + HOUR].map(goes), [
      true,
      true,
      true,
      false,
      false,
    ]);
  });

  it('a removed queue or one whose agent changes loses the press; the others keep theirs', () => {
    read(93);
    const run = (runner: 'claude' | 'codex') => ({ runner, model: 'default', start: 'now' as const });
    const save = (runs: ReturnType<typeof run>[]) =>
      store.saveQueueSetting({ queues: runs.length, runs, seen: store.forecastSettings().get(), save: [] }, 'page');
    const goes = () => [1, 2, 3].map((q) => store.queues().grants.goesOn(q, 'claude', HOLD, new Date(at)));
    save([run('claude'), run('claude'), run('claude')]);
    for (const queue of [1, 2, 3]) store.saveQueueGoOn({ queue, provider: 'claude', on: true }, 'page');
    assert.deepEqual(goes(), [true, true, true]);
    save([run('claude'), run('codex')]);
    save([run('claude'), run('claude'), run('claude')]);
    assert.deepEqual(goes(), [true, false, false]);
  });

  it('a queue that is not on takes no press', () => {
    read(93);
    assert.throws(() => store.saveQueueGoOn({ queue: 8, provider: 'claude', on: true }, 'page'), /Q-08 is not on/);
    assert.deepEqual(rows(), []);
  });

  it('crosses to the process that holds the Ledger, and so does its refusal', async () => {
    const home = join(dir, 'home');
    mkdirSync(home);
    writeFileSync(join(home, 'config.json'), '{}');
    read(93);
    const runtime = new Runtime(join(home, 'nerv.sqlite'), undefined, home);
    try {
      await runtime.ready();
      runtime.forecastSettings().save({ queues: 1 });
      assert.deepEqual(await runtime.saveQueueGoOn({ queue: 1, provider: 'claude', on: true }, 'page'), {
        queue: 1,
        provider: 'claude',
        until,
      });
      assert.equal(runtime.queues().grants.goesOn(1, 'claude', HOLD, new Date(at)), true);
      read(50);
      await assert.rejects(
        runtime.saveQueueGoOn({ queue: 1, provider: 'claude', on: true }, 'page'),
        (e) => e instanceof RpcFault && e.code === SETTING_CHANGED && /not at 90% of its 5-hour limit/.test(e.message),
      );
    } finally {
      await runtime.close();
    }
  });

  it('with no usage store on this base there is nothing to lift', () => {
    rmSync(join(dir, 'allowances'), { recursive: true });
    assert.throws(() => store.saveQueueGoOn({ queue: 1, provider: 'claude', on: true }, 'page'), /nothing holds Q-01/);
  });

  it('a window under 90% has nothing to lift', () => {
    read(50);
    assert.throws(
      () => store.saveQueueGoOn({ queue: 1, provider: 'claude', on: true }, 'page'),
      /not at 90% of its 5-hour limit/,
    );
    assert.deepEqual(rows(), []);
  });

  it('chat, a model, an MCP call, another base, the CLI and the API cannot make or approve it', () => {
    read(93);
    const args = { queue: 1, provider: 'claude', until };
    for (const action of [
      { tool: 'queue.go_on', args },
      { tool: ' Queue.Go_On ', args },
      { tool: 'kaji.run', args: { base: 'NERV-02', tool: 'queue.go_on', args } },
    ]) {
      const sortie = store.ledger.openSortie('misato', 'an invented request', 'trusted');
      assert.throws(() => store.runAction(sortie, { ...action, stage: 'production' }), /page or the phone|no tool/);
    }
    const sortie = store.ledger.openSortie('owner', 'an invented request', 'trusted');
    const { approvalId } = store.ledger.propose(sortie, { tool: 'queue.go_on', args, stage: 'production' });
    for (const source of ['telegram', 'peer:NERV-01', 'api', 'cli', 'grant:invented'])
      assert.throws(() => store.decide(approvalId!, 'approve', source), /page or the phone/);
    assert.equal(store.queues().grants.goesOn(1, 'claude', HOLD, new Date(at)), false);
  });

  it('the route takes a page session, never the admin token, and the queues move at once', async () => {
    read(93);
    const saved: boolean[] = [];
    Object.assign(store, { queuesSaved: async (changed: boolean) => void saved.push(changed) });
    const server = makeServer(store, token, { language: 'en', timeZone: 'Europe/Rome' });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', () => done()));
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const send = async (bearer: string, body: unknown) =>
      (
        await fetch(origin + '/api/queues/window', {
          method: 'POST',
          headers: { authorization: 'Bearer ' + bearer, 'content-type': 'application/json' },
          body: JSON.stringify(body),
        })
      ).status;
    try {
      const page = await ownerSession(origin, token);
      assert.equal(await send(token, { queue: 1, provider: 'claude', on: true }), 403);
      for (const bad of [
        { queue: 1, provider: 'claude' },
        { provider: 'claude', on: true },
        { queue: 9, provider: 'claude', on: true },
        { queue: 1, provider: 'other', on: true },
        { queue: 1, provider: 'claude', on: true, until },
      ])
        assert.equal(await send(page, bad), 400, JSON.stringify(bad));
      assert.deepEqual(rows(), []);
      assert.equal(await send(page, { queue: 1, provider: 'claude', on: true }), 200);
      assert.equal(rows()[0]!.source, 'owner-setting:page');
      assert.deepEqual(saved, [false]);
      read(40);
      assert.equal(await send(page, { queue: 1, provider: 'claude', on: true }), 409);
    } finally {
      await new Promise<void>((done) => {
        server.close(() => done());
        server.closeAllConnections();
      });
    }
  });
});
