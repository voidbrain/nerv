// A role's timer that throws ends NERV: an unreadable config.json did, out of the lander's. Every timer of a role goes
// through src/watch-rounds.ts, which says the fault and looks again at the next one.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { later, rounds } from '../src/watch-rounds.ts';

const SRC = new URL('../src/', import.meta.url);
const ROLE =
  /^(lander|landing|auto-land|may-land|owner-answer|pr-review|review|updater|update|keeper|machine|role|planner|research|live-helpers|held-watch|queue-supervisor).*\.ts$/;
/** Timers with a guard of their own. */
const OWN: Record<string, string> = {
  'update-drain.ts': 'it catches a busy database itself',
  'update-progress.ts': 'it draws a line in the terminal, in no service',
  'update-scheduler.ts': 'its tick is a promise whose failure goes to onError',
};

test('no role has a timer without a guard', () => {
  const files = readdirSync(SRC).filter((f) => ROLE.test(f));
  assert.ok(files.length > 20);
  // Every repeated look, and a single one that calls back into the role.
  const bare = /\bsetInterval\(|\bsetTimeout\(\(\) => (?:void )?(?:\{\s*)?(?:void )?this\b/;
  const found = files.filter((f) => !OWN[f] && bare.test(readFileSync(new URL(f, SRC), 'utf8')));
  assert.deepEqual(found, [], 'use rounds() or later() of src/watch-rounds.ts');
});

test('a look that throws, at once or later, is said, and the next one comes', async (t) => {
  const said = t.mock.method(console, 'error', () => undefined);
  let looks = 0;
  const timer = rounds(
    'Invented look',
    () => {
      if (++looks === 1) throw new Error('config.json cannot be read');
      return Promise.reject(new Error('later'));
    },
    5,
  );
  later(
    'Invented one',
    () => {
      throw new Error('once');
    },
    5,
  );
  for (let i = 0; i < 100 && looks < 3; i++) await new Promise((r) => setTimeout(r, 5));
  clearInterval(timer);
  assert.ok(looks >= 3);
  const lines = said.mock.calls.map((c) => String(c.arguments[0]));
  for (const line of [
    'Invented look failed: config.json cannot be read',
    'Invented look failed: later',
    'Invented one failed: once',
  ])
    assert.ok(lines.includes(line), line);
});
