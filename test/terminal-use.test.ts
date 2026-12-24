/** F-174-T05: what an agent's window says of its provider's use: a limit reached, an old reading, two accounts. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readAllowances, usageView, type AllowanceSnapshot, type CodexLimitHit } from '../src/usage-allowance.ts';
import { agentUse } from '../web/src/terminal-use.ts';

const NOW = Date.parse('2026-12-24T10:00:00Z');
const at = (minutes: number) => new Date(NOW + minutes * 60_000).toISOString();
const reading = (
  provider: string,
  observed: number,
  windows: [string, number, number, number][],
): AllowanceSnapshot => ({
  provider,
  observedAt: at(observed),
  buckets: windows.map(([bucket, windowMinutes, usedPercent, resets]) => ({
    bucket,
    windowMinutes,
    usedPercent,
    resetsAt: at(resets),
  })),
});
const use = (agent: string | undefined, snapshots: AllowanceSnapshot[], hit: CodexLimitHit | null = null) =>
  agentUse(usageView(snapshots, NOW, undefined, [], undefined, hit), agent, NOW, 'en');

test('the shortest window that holds, with its share', () => {
  const claude = reading('claude', -5, [
    ['seven_day', 10080, 27, 5000],
    ['five_hour', 300, 42, 100],
  ]);
  const u = use('claude', [claude])!;
  assert.deepEqual([u.label, u.used, u.text], ['5 h', 42, '5 h: 42%']);
  assert.equal(use(undefined, [claude]), undefined);
  assert.equal(use('qwen', [claude]), undefined, 'nobody reports it');
});

test("Codex's limit shows as reached, with its reset when known", () => {
  const known = use('codex', [], { at: at(-15), resetAt: at(90) })!;
  assert.deepEqual([known.used, known.tone], [100, 'danger']);
  assert.match(known.text, /^limit reached, resets .*\d\d:\d\d$/);
  assert.equal(use('codex', [], { at: at(-15), resetAt: null })!.text, 'limit reached');
});

test('a used up week counts more than a fresh session', () => {
  const u = use('claude', [
    reading('claude', -1, [
      ['five_hour', 300, 3, 200],
      ['seven_day', 10080, 100, 3000],
    ]),
  ])!;
  assert.deepEqual([u.used, u.tone], [100, 'danger']);
  assert.match(u.text, /^limit reached, resets /);
});

test('an old reading says its age; one whose window is over says nothing', () => {
  assert.equal(use('claude', [reading('claude', -280, [['five_hour', 300, 42, 15]])])!.text, '5 h: 42%, 4 h ago');
  assert.equal(use('claude', [reading('claude', -20, [['five_hour', 300, 42, 15]])])!.text, '5 h: 42%, 20 min ago');
  assert.equal(use('claude', [reading('claude', -310, [['five_hour', 300, 42, 15]])]), undefined);
  assert.equal(use('claude', [reading('claude', -20, [['five_hour', 300, 42, -1]])]), undefined);
});

test('readings of two accounts of one provider give no number, since none names its account', (t) => {
  const store = mkdtempSync(join(tmpdir(), 'nerv-use-'));
  t.after(() => rmSync(store, { recursive: true, force: true }));
  mkdirSync(join(store, 'allowances'));
  const keep = (n: number, s: AllowanceSnapshot) =>
    writeFileSync(
      join(store, 'allowances', `${String(n).padStart(64, '0')}.json`),
      JSON.stringify({ version: 1, ...s }),
    );
  // One account: its session began anew, its week goes on with a reset a few seconds apart.
  keep(
    1,
    reading('claude', -400, [
      ['five_hour', 300, 90, -200],
      ['seven_day', 10080, 20, 5000],
    ]),
  );
  keep(
    2,
    reading('claude', -5, [
      ['five_hour', 300, 42, 100],
      ['seven_day', 10080, 27, 5000.1],
    ]),
  );
  assert.equal(use('claude', readAllowances(store))!.used, 42);
  // Unused, a window has no real reset yet: it moves with each reading.
  keep(3, reading('codex', -60, [['primary', 300, 0, 240]]));
  keep(4, reading('codex', -5, [['primary', 300, 12, 295]]));
  assert.equal(use('codex', readAllowances(store))!.used, 12);
  // But a used window that still runs and the newest one unused: another account. A reading is a file of its own, never
  // written again (B-436-T09).
  for (const n of [3, 4]) rmSync(join(store, 'allowances', `${String(n).padStart(64, '0')}.json`));
  keep(5, reading('codex', -60, [['primary', 300, 95, 100]]));
  keep(6, reading('codex', -5, [['primary', 300, 0, 295]]));
  assert.equal(use('codex', readAllowances(store)), undefined);
  keep(
    7,
    reading('claude', -30, [
      ['five_hour', 300, 80, 220],
      ['seven_day', 10080, 60, 900],
    ]),
  );
  assert.equal(use('claude', readAllowances(store)), undefined);
});
