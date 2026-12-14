// F-170-T25: each provider's weekly allowance in agent hours: the agent hours its jobs landed in the last 7 days over
// the week's share used (owner 2026-12-08, "2 ok"; split by each job's provider, owner 2026-12-14). Invented data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { jobProvider, landedByProvider, providerAllowances, weeklyUsed } from '../src/provider-allowance.ts';
import type { WorkGraphNode } from '../src/live-index.ts';
import type { UsageView } from '../src/usage-allowance.ts';

const DAY = 86_400_000;
const now = Date.UTC(2030, 0, 10, 9);
const day = (n: number) => new Date(now - n * DAY).toISOString();

const step = (id: string, over: Partial<WorkGraphNode>) =>
  ({ id: 'alpha:' + id, kind: 'step', ownerKind: null, actualHours: null, agentHours: 2, ...over }) as WorkGraphNode;
const job = (stepId: string, agent: string, started: string) => ({ repoId: 'alpha', stepId, agent, started });

test('F-170-T25: a job names its provider; the API-credit runner is no allowance', () => {
  assert.equal(jobProvider('claude'), 'claude');
  assert.equal(jobProvider('codex'), 'codex');
  assert.equal(jobProvider('opencode'), 'local');
  assert.equal(jobProvider('claude-sdk'), null);
});

test('F-170-T25: the hours landed in the last 7 days go to the provider of the newest job on each step', () => {
  const nodes = [
    step('A', { closedOn: day(1), actualHours: 3 }),
    step('B', { implementedOn: day(2) }),
    step('C', { closedOn: day(3), actualHours: 1.5 }),
    step('D', { closedOn: day(8), actualHours: 9 }),
    step('E', { closedOn: day(1), actualHours: 4 }),
    step('O', { closedOn: day(1), ownerKind: 'check', actualHours: 5 }),
  ];
  const jobs = [
    job('A', 'codex', day(3)),
    job('A', 'claude', day(2)),
    job('B', 'claude', day(3)),
    job('C', 'opencode', day(4)),
    job('D', 'claude', day(9)),
    job('E', 'claude-sdk', day(2)),
  ];
  assert.deepEqual(landedByProvider(nodes, jobs, now), { claude: 5, local: 1.5 });
});

test("F-170-T25: the week's share used is the weekly window of each provider's newest snapshot", () => {
  const view: UsageView = {
    state: 'ready',
    providers: [
      {
        provider: 'claude',
        observedAt: day(0),
        ageMinutes: 0,
        windows: [
          {
            bucket: 'session',
            letter: 'S',
            windowMinutes: 300,
            usedPercent: 80,
            expectedPercent: null,
            tone: 'ok',
            resetsAt: null,
          },
          {
            bucket: 'week',
            letter: 'W',
            windowMinutes: 10080,
            usedPercent: 40,
            expectedPercent: null,
            tone: 'ok',
            resetsAt: null,
          },
        ],
      },
      { provider: 'codex', observedAt: day(0), ageMinutes: 0, windows: [] },
    ],
  };
  assert.deepEqual(weeklyUsed(view), { claude: 40 });
  assert.deepEqual(weeklyUsed({ state: 'unavailable', reason: 'none' }), {});
});

test("F-170-T25: a provider's week in agent hours is its landed hours over the share used; unknown without either", () => {
  const a = providerAllowances({ claude: 30, codex: 4 }, { claude: 40, antigravity: 10 });
  assert.deepEqual(a.claude, { landed: 30, used: 40, weekHours: 75 });
  assert.deepEqual(a.codex, { landed: 4, used: null, weekHours: null }, 'no snapshot: allowance unknown');
  assert.deepEqual(a.antigravity, { landed: 0, used: 10, weekHours: null }, 'no landed work: allowance unknown');
  assert.deepEqual(a.local, { landed: 0, used: null, weekHours: null });
});
