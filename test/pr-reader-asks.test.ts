import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { PrPoller, PrThreads } from '../src/pr-threads.ts';
import { Store } from '../src/store.ts';

// B-653: on 2026-12-31 a lander that waited on one PR made NERV read every open PR of every project once a minute, 45
// of them, until GitHub's hourly limit was used up and the lander itself was refused.
const MINUTE = 60_000;
const OPEN = JSON.stringify({ state: 'OPEN', mergeable: 'MERGEABLE', reviewDecision: '', statusCheckRollup: [] });

function setup(t: TestContext, { spare = async () => true, gh = () => OPEN }: Partial<Given> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'nerv-pr-reader-'));
  const store = new Store(join(root, 'nerv.db'));
  t.after(() => {
    store.close();
    rmSync(root, { recursive: true, force: true });
  });
  const threads = new PrThreads(store.db);
  for (const n of [1, 2, 3, 4]) threads.watch(`https://github.com/example/sample/pull/${n}`);
  let now = Date.parse('2030-01-01T10:00:00Z');
  let asked: number[] = [];
  let refusals = 0;
  const poller = new PrPoller(
    threads,
    (args) => {
      asked.push(Number(args[2]));
      return gh(Number(args[2]));
    },
    undefined,
    { spare, refused: () => refusals++, now: () => now },
  );
  return {
    /** A lander waits on this PR, as it does every two seconds. */
    wait: (pr: number) => threads.leasePrs({ repo: 'example/sample', prs: [pr], ttlMs: 30_000 }, now),
    stop: () => poller.stop(),
    refusals: () => refusals,
    later: (ms: number) => (now += ms),
    /** The PRs one round asks GitHub about. */
    round: async () => {
      asked = [];
      await poller.tick();
      return asked;
    },
  };
}
interface Given {
  spare: () => Promise<boolean>;
  gh: (pr: number) => string;
}

test('B-653: while a lander waits on one PR, only that one is read each minute; the others every ten minutes', async (t) => {
  const s = setup(t);
  s.wait(3);
  assert.deepEqual((await s.round()).sort(), [1, 2, 3, 4], 'the first round knows nothing yet');
  for (let minute = 1; minute < 10; minute++) {
    s.later(MINUTE);
    s.wait(3);
    assert.deepEqual(await s.round(), [3], `minute ${minute}`);
  }
  s.later(MINUTE);
  s.wait(3);
  const all = await s.round();
  assert.equal(all[0], 3, 'the one somebody waits for comes first');
  assert.deepEqual(all.sort(), [1, 2, 3, 4]);
});

test('B-653: a PR somebody starts to wait on is read in the next round, between two full ones', async (t) => {
  const s = setup(t);
  await s.round();
  s.later(MINUTE);
  s.wait(2);
  assert.deepEqual(await s.round(), [2]);
  s.later(MINUTE);
  assert.deepEqual(await s.round(), [], 'nobody waits any more');
});

test("B-653: while GitHub's limit is short only what somebody waits for is read; the others follow once there is room", async (t) => {
  let room = false;
  const s = setup(t, { spare: async () => room });
  s.wait(4);
  assert.deepEqual(await s.round(), [4]);
  room = true;
  s.later(MINUTE);
  s.wait(4);
  assert.deepEqual((await s.round()).sort(), [1, 2, 3, 4]);
});

test('B-653: a refusal for the limit ends the round: the other PRs are not asked only to be refused too', async (t) => {
  let refuse = true;
  const s = setup(t, {
    gh: () => {
      if (refuse)
        throw Object.assign(new Error('Command failed'), { stderr: 'GraphQL: API rate limit already exceeded' });
      return OPEN;
    },
  });
  assert.equal((await s.round()).length, 1);
  assert.equal(s.refusals(), 1, 'the other background readers hear of it');
  refuse = false;
  s.later(MINUTE);
  assert.deepEqual((await s.round()).sort(), [1, 2, 3, 4], 'a round that was cut short is made again');
});

test('B-653: a stop while the limit is asked reads nothing more', async (t) => {
  let answer: (room: boolean) => void = () => {};
  const s = setup(t, { spare: () => new Promise((done) => (answer = done)) });
  const round = s.round();
  await new Promise(setImmediate);
  s.stop();
  answer(true);
  assert.deepEqual(await round, []);
});

test('B-653: one PR that cannot be read stops no other', async (t) => {
  const s = setup(t, {
    gh: (pr) => {
      if (pr === 1) throw new Error('not found');
      return OPEN;
    },
  });
  assert.deepEqual((await s.round()).sort(), [1, 2, 3, 4]);
});
