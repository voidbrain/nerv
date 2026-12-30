// B-647-T06: pages are cleaned two at a time at most, however many are asked for.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inTurn } from '../src/page-clean.ts';

test('no more than two run at the same time, and each has its turn, also after one that fails', async () => {
  let [now, most] = [0, 0];
  const turn = inTurn(2);
  const work = async (n: number) => {
    most = Math.max(most, ++now);
    await new Promise((next) => setTimeout(next, 5));
    now--;
    if (n === 2) throw new Error('it failed');
    return n;
  };
  const done = await Promise.all([1, 2, 3, 4, 5].map((n) => turn(() => work(n)).catch((e: Error) => e.message)));
  assert.deepEqual([done, most], [[1, 'it failed', 3, 4, 5], 2]);
});
