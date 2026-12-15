// B-328-T01: on a loaded Windows runner a Runtime's nervous child spent over 10 s in each of its SQLite start-up steps
// ("database: first reads", then "first scheduler tick"; run 48825286782, job 150124966159, both tests at once), so
// the two pilot tests were cancelled at their 30 s limit while `Runtime.ready()` was still waiting for READY, which it
// does for up to STARTUP_MS (30 s). A test that starts a Runtime waits on that condition: its limit is the start-up
// deadline plus its own work, so a slow start passes or fails with the runtime's own "not ready" reason, never as a
// cancellation. model-usage (15 s, run 49273267367) had a limit below the start-up deadline itself. As B-117 did for
// worker-outbox.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { STARTUP_MS } from '../src/process-client.ts';

const runtimeTests = [
  ['pilot-model.test.ts', 'pilot model API changes one specialist'],
  ['pilots.test.ts', 'through every process: the pilot whose keywords fit advises on its own model'],
  ['model-usage.test.ts', 'real provider → brain → coordinator → SQLite → authenticated HTTP reconciles'],
] as const;

test('B-328: a test that starts a Runtime allows the start-up deadline plus its own work', () => {
  for (const [file, title] of runtimeTests) {
    const source = readFileSync(new URL(`./${file}`, import.meta.url), 'utf8');
    const at = source.indexOf(title);
    assert.ok(at >= 0, `${file} has the test "${title}"`);
    const limit = /\{\s*timeout:\s*([^}]+?)\s*\}/.exec(source.slice(at, at + 400))?.[1];
    assert.ok(limit, `${file}: "${title}" sets its own timeout`);
    const plus = /^STARTUP_MS \+ ([\d_]+)$/.exec(limit);
    const ms = plus ? STARTUP_MS + Number(plus[1]!.replaceAll('_', '')) : Number(limit.replaceAll('_', ''));
    assert.ok(ms > STARTUP_MS, `${file}: "${title}" timeout ${limit} must exceed STARTUP_MS (${STARTUP_MS} ms)`);
  }
});
