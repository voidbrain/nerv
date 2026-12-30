// F-256-T15: what a role looks at on a timer may fail, and NERV goes on. A timer's error has no caller: it ends the whole
// process. So the files of the roles start their timers only through src/timers.ts, which says what failed.
import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { every, later } from '../src/timers.ts';

const ROLE_FILE =
  /^(?:keeper|role|landing|lander|review|updater|machine-keeper|planner|research|watch-rounds|held-watch)/;

test('F-256-T15: no file of a role starts a timer whose error nobody catches', () => {
  const files = readdirSync('src').filter((f) => f.endsWith('.ts') && ROLE_FILE.test(f));
  assert.ok(files.includes('researcher.ts') && files.includes('lander.ts') && files.length > 20);
  const bare = files.flatMap((f) =>
    readFileSync(`src/${f}`, 'utf8')
      .split('\n')
      .flatMap((l, i) => (/\bset(?:Interval|Timeout)\(/.test(l) ? [`${f}:${i + 1}`] : [])),
  );
  assert.deepEqual(bare, [], 'use every() or later() of src/timers.ts');
});

test('F-256-T15: a look that throws, at once or later, is said and comes again', async () => {
  const said = mock.method(console, 'error', () => undefined);
  let looks = 0;
  await new Promise<void>((done) => {
    const timer = every(
      'The invented look',
      () => {
        if (++looks === 4) {
          clearInterval(timer);
          done();
        }
        if (looks % 2) throw new Error('at once');
        return Promise.reject(new Error('later'));
      },
      2,
    );
  });
  await new Promise<void>((done) =>
    later(
      'The end',
      () => {
        done();
        throw new Error('once');
      },
      1,
    ),
  );
  await new Promise((done) => setImmediate(done));
  const lines = said.mock.calls.map((c) => String(c.arguments[0]));
  said.mock.restore();
  for (const line of ['The invented look failed: at once', 'The invented look failed: later', 'The end failed: once'])
    assert.ok(lines.includes(line), line);
});
