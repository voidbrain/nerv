// F-011-T11: what a paired panel gets of the agents' allowances; invented readings.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { usageView } from '../src/usage-allowance.ts';
import { panelCredit, panelUsage } from '../src/usage-read.ts';

/** The agents with a reading: the others stand after them, with no window. */
const read = (v: Parameters<typeof panelUsage>[0]) => panelUsage(v, NOW).filter((p) => p.limit || p.windows.length);
const NOW = Date.parse('2026-12-25T10:00:00.000Z');
const at = (hours: number) => new Date(NOW + hours * 3_600_000).toISOString();
const week = (usedPercent: number, resets = 24) => ({
  bucket: 'week',
  usedPercent,
  windowMinutes: 10080,
  resetsAt: at(resets),
});
const session = (usedPercent: number, resets = 1) => ({
  bucket: 'session',
  usedPercent,
  windowMinutes: 300,
  resetsAt: at(resets),
});
const view = (provider: string, ...buckets: ReturnType<typeof week>[]) =>
  usageView([{ provider, observedAt: at(-0.1), buckets }], NOW);

test('the shorter window comes first, with whole numbers, the even pace and the seconds to the reset', () => {
  assert.deepEqual(read(view('claude', week(27.4), session(95.6))), [
    {
      name: 'Claude',
      limit: false,
      windows: [
        { letter: 'S', used: 96, pace: 80, over: true, resetS: 3600 },
        { letter: 'W', used: 27, pace: 86, over: false, resetS: 86400 },
      ],
    },
  ]);
});

test('a reading past its reset has no window, an unknown share is null, and nothing is shown without a store', () => {
  assert.deepEqual(panelUsage(view('claude', session(50, -0.05)), NOW)[0], {
    name: 'Claude',
    limit: false,
    windows: [],
  });
  const unknown = usageView(
    [
      {
        provider: 'antigravity',
        observedAt: at(-0.1),
        buckets: [],
        unknown: [{ bucket: 'weekly', windowMinutes: 10080, resetsAt: at(1) }],
      },
    ],
    NOW,
  );
  assert.deepEqual(panelUsage(unknown, NOW)[0]?.windows, [
    { letter: 'W', used: null, pace: null, over: false, resetS: 3600 },
  ]);
  assert.deepEqual(panelUsage({ state: 'unavailable', reason: 'none' }, NOW), []);
});

test('an agent without a reading keeps its place, after those NERV has one of', () => {
  const v = usageView([{ provider: 'claude', observedAt: at(-0.1), buckets: [week(45)] }], NOW);
  assert.deepEqual(
    panelUsage(v, NOW).map((p) => [p.name, p.windows.length]),
    [
      ['Claude', 1],
      ['Antigravity', 0],
      ['Qwen', 0],
    ],
  );
});

test('at most four agents; one at its limit counts without a window', () => {
  const many = usageView(
    ['a', 'b', 'c', 'd', 'e'].map((provider) => ({ provider, observedAt: at(-0.1), buckets: [week(1)] })),
    NOW,
  );
  assert.equal(panelUsage(many, NOW).length, 4);
  const hit = usageView([], NOW, undefined, undefined, undefined, { at: at(-1), resetAt: at(1) } as never);
  assert.deepEqual(read(hit), [{ name: 'Codex', limit: true, windows: [] }]);
});

test('the API credit is the sum of the grants that hold, with the days to the first end; none is null', () => {
  const grants = [
    { name: 'Max', usd: 100, expires: '2026-12-27', usedUsd: 99.49 },
    { name: 'Gift', usd: 20, expires: '2027-01-31' },
    { name: 'Old', usd: 50, expires: '2026-12-01' },
  ];
  assert.deepEqual(panelCredit(usageView([], NOW, undefined, grants), NOW), {
    leftCents: 2051,
    totalCents: 12000,
    days: 2,
  });
  assert.equal(panelCredit(usageView([], NOW), NOW), null);
  assert.equal(panelCredit({ state: 'unavailable', reason: 'none' }, NOW), null);
});
