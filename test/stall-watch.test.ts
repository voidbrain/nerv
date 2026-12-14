// F-191-T01: idle and overdue notices across the join: the scan goes through the stall ledger (SQLite) to one inbox
// item in a real Store, which every channel delivers (push first, Telegram fallback). Each stall is said once, clears
// itself, and an unreadable source changes nothing. The readers: green PRs from gh, a lander's lock, Land cards.
// Neutral invented data.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.ts';
import type { StallScan } from '../src/stall-notices.ts';
import { checkStalls, greenPrs, landCards, landerHeld, StallLedger } from '../src/stall-watch.ts';

const T0 = new Date('2026-12-14T09:00:00Z');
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
      assert.deepEqual(await run(at(119)), []);
      assert.deepEqual(briefs(store), []);
      assert.deepEqual(await run(at(120)), ['idle']);
      assert.deepEqual(briefs(store), [
        'Nothing is moving:\n• No agent running since today 09:00: 1 ready step waits (alpha:S01).',
      ]);
      // Said once: later checks send nothing more while it lasts, and Your turn lists it.
      assert.deepEqual(await run(at(180)), []);
      assert.deepEqual(
        ledger.open().map((r) => [r.key, r.since, r.raised]),
        [['idle', '2026-12-14T09:00:00.000Z', '2026-12-14T11:00:00.000Z']],
      );
      // An unreadable graph changes nothing; an agent running clears it.
      scan = { stalls: [], unread: ['idle'] };
      await run(at(190));
      assert.equal(ledger.open().length, 1);
      scan = { stalls: [], unread: [] };
      await run(at(200));
      assert.deepEqual(ledger.open(), []);
      // It recurs: a new since, and a new notice two hours later.
      scan = idle;
      await run(at(300));
      assert.deepEqual(await run(at(419)), []);
      assert.deepEqual(await run(at(420)), ['idle']);
      assert.equal(briefs(store).length, 2);
    } finally {
      store.close();
    }
  });

  it('every stall due in one check goes out as one message; a failed delivery is tried again', async () => {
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
      let fail = true;
      const run = () =>
        checkStalls({
          ledger,
          scan: async () => scan,
          notify: async (m) => {
            if (fail) throw new Error('inbox down');
            store.addBrief(m, at(0));
          },
          language: 'it',
          timeZone: 'UTC',
          now: at(0),
        });
      await assert.rejects(run(), /inbox down/);
      assert.deepEqual(briefs(store), []);
      fail = false;
      assert.deepEqual(await run(), ['overdue:alpha:audit', 'queue:1']);
      assert.deepEqual(briefs(store), [
        'Niente si muove:\n• Alpha: audit in ritardo dal 1 dic.\n• La coda prevista per oggi 08:00 non è partita.',
      ]);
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

  it('greenPrs keeps the green PRs that are not merge trains, and throws when gh fails', () => {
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
      greenPrs('alpha', (a) => {
        args = a;
        return JSON.stringify(list);
      }),
      [1, 6],
    );
    assert.deepEqual(args.slice(0, 4), ['pr', 'list', '--repo', 'voidbrain/alpha']);
    assert.throws(() => greenPrs('alpha', () => 'nope'));
    assert.throws(() =>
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
        store.ledger.propose(sortie, { tool, args: { repo: 'alpha', pr, head: 'a'.repeat(40) }, stage: 'prototype' });
      propose('github.land_pr', 7);
      propose('github.train_add', 8);
      propose('github.update_branch', 9);
      const decided = propose('github.land_pr', 10);
      store.decide(decided.approvalId!, 'reject', 'api');
      assert.deepEqual([...landCards(store.db, new Date())].sort(), ['alpha#7', 'alpha#8']);
      assert.deepEqual([...landCards(store.db, new Date(Date.now() + 86_400_000))], [], 'expired cards wait no more');
    } finally {
      store.close();
    }
  });
});
