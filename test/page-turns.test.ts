// B-647-T06: pages are cleaned two at a time at most, however many are asked for.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanPage, inTurn } from '../src/page-clean.ts';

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

test('a process that dies, never ends or has no memory left gives its turn back', { timeout: 60_000 }, async () => {
  const start = (code: string) => ['--import', `data:text/javascript,${encodeURIComponent(code)}`];
  const ways = {
    dies: { execArgv: start('process.exit(3)') },
    // Less than it takes to start: half a second in all.
    'never ends': { execArgv: start('for (;;);'), ms: -2500 },
    'has no memory left': { execArgv: start('const a = []; for (;;) a.push(new Array(1e5).fill(a.length));') },
  };
  for (const [way, options] of Object.entries(ways)) {
    // Both turns, and one more that waits for them.
    const all = await Promise.all([1, 2, 3].map(() => cleanPage('<p>a', options)));
    assert.deepEqual(
      all.map(({ asText, page }) => [asText, page]),
      Array(3).fill([true, '<!doctype html><pre>&lt;p&gt;a</pre>']),
      way,
    );
    assert.equal((await cleanPage('<p>a')).asText, false, `after one that ${way}`);
  }
});
