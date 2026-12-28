import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { decideRouteHops, parseRouteDecision, routed, ROUTE_REASONS } from '../src/route-decision.ts';
import { callModelWithUsage } from '../src/model-call-usage.ts';
import { cloudBudgetRefusal } from '../src/cloud-budget.ts';
import { misatoCloudFallback } from '../src/model-fallback.ts';
import { UsageStore, type UsageObservation } from '../src/model-usage.ts';
import type { ProcessClient } from '../src/process-client.ts';

const base = {
  sortieId: 'sortie-1',
  request: 'misato.step',
  pilot: 'Generic pilot',
  role: 'misato',
  model: 'haiku-5-5',
} as const;

const reasonsOf = (d: ReturnType<typeof decideRouteHops>) => d.hops.map((h) => h.reason);

test('a sortie stores request, pilot, role, route, model and one reason code per hop', () => {
  const d = decideRouteHops({ ...base, route: 'cloud', cloudEnabledForRole: true, selectedByCost: true });
  assert.deepEqual(
    { request: d.request, pilot: d.pilot, role: d.role, route: d.route, model: d.model, sortieId: d.sortieId },
    {
      request: 'misato.step',
      pilot: 'Generic pilot',
      role: 'misato',
      route: 'cloud',
      model: 'haiku-5-5',
      sortieId: 'sortie-1',
    },
  );
  assert.deepEqual(
    d.hops.map((h) => [h.from, h.to]),
    [
      ['role', 'route'],
      ['route', 'model'],
    ],
  );
  assert.deepEqual(reasonsOf(d), ['cloud-enabled-for-role', 'cheapest-passing-model']);
});

test('each reason the router can give has a code', () => {
  assert.deepEqual([...ROUTE_REASONS].sort(), [
    'casper-always-local',
    'cheapest-passing-model',
    'cloud-by-owner-choice',
    'cloud-enabled-for-role',
    'fallback-after-failure',
    'local-budget-used-up',
    'local-by-owner-choice',
    'local-category-denied',
    'subscription-by-owner-choice', // F-154-T08
  ]);
  const local = { ...base, route: 'local', model: 'gemma4:26b' } as const;
  assert.equal(decideRouteHops({ ...local, budgetUsedUp: true }).hops[0]!.reason, 'local-budget-used-up');
  assert.equal(decideRouteHops({ ...local, categoryDenied: true }).hops[0]!.reason, 'local-category-denied');
  assert.equal(decideRouteHops({ ...local }).hops[0]!.reason, 'local-by-owner-choice');
  assert.equal(decideRouteHops({ ...local, role: 'casper', pilot: 'Casper' }).hops[0]!.reason, 'casper-always-local');
  const fallback = decideRouteHops({ ...base, route: 'cloud', cloudEnabledForRole: true, fallbackAfterFailure: true });
  assert.deepEqual(reasonsOf(fallback), ['fallback-after-failure', 'fallback-after-failure']);
});

test('Casper is always local: a cloud route for Casper is not a decision the router can record', () => {
  assert.throws(
    () => decideRouteHops({ ...base, role: 'casper', route: 'cloud', cloudEnabledForRole: true }),
    /Casper/,
  );
});

test('a stored decision keeps only codes and names: no prompt or private text can enter it', () => {
  const d = decideRouteHops({ ...base, route: 'cloud', cloudEnabledForRole: true, selectedByCost: true });
  assert.deepEqual(parseRouteDecision(JSON.parse(JSON.stringify(d))), d);
  assert.equal(parseRouteDecision({ ...d, prompt: 'private sentinel' }), null);
  assert.equal(parseRouteDecision({ ...d, hops: [{ ...d.hops[0], reason: 'because my diary says so' }] }), null);
  assert.equal(parseRouteDecision({ ...d, pilot: 'x'.repeat(500) }), null);
  assert.equal(parseRouteDecision('private sentinel'), null);
});

const observation: UsageObservation = {
  route: 'cloud',
  requestedModel: 'haiku-5-5',
  returnedModel: 'haiku-5-5',
  inputTokens: 1,
  outputTokens: 1,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  durationMs: 5,
  outcome: 'success',
};

/** A nervous process that keeps its usage in a real UsageStore, and a brain that answers as the router decided. */
function link(decision: unknown) {
  const usage = new UsageStore(new DatabaseSync(':memory:'));
  const nervous = {
    call: async (method: string, params: Record<string, unknown>) => {
      if (method === 'usage.begin') return usage.begin(params.operation as string);
      if (method === 'usage.cloudSpend') return {};
      if (method === 'usage.finish') {
        usage.finish(params.id as string, params.observation as UsageObservation | null, [], params.decision);
        return true;
      }
      return {};
    },
  } as unknown as ProcessClient;
  const brain = {
    call: async () => ({ value: { plan: 'ok' }, accounting: observation, decision }),
  } as unknown as ProcessClient;
  return { usage, nervous, brain };
}

test('the router, the F-155 fallback and the F-156 budget decide once; the sortie keeps that decision, whatever the config says later', async () => {
  // The brain decides with the F-156 budget and the F-155 selector as they are at that moment.
  const cloud = { model: 'claude-haiku-5-5', monthlyLimitEur: 10, eurPerUsd: 1 } as never;
  const price = {
    route: 'cloud',
    model: 'claude-haiku-5-5',
    currency: 'EUR',
    source: 'https://provider.example/prices',
    asOf: '2026-12-01',
    input: 1,
    output: 1,
    cacheRead: 1,
    cacheWrite: 1,
  } as const;
  const budgetUsedUp = (spent: number) => cloudBudgetRefusal(cloud, { EUR: spent }, [price]) !== undefined;
  assert.equal(budgetUsedUp(1), false);
  const fallback = misatoCloudFallback({
    enabled: true,
    failure: 'timeout',
    cloudModel: 'claude-haiku-5-5',
    categoryAllowed: true,
    budgetRoom: !budgetUsedUp(10),
    localOnly: false,
  });
  assert.equal(fallback.fallback, false);
  const decided = decideRouteHops({
    ...base,
    route: 'local',
    model: 'gemma4:26b',
    budgetUsedUp: !fallback.fallback && budgetUsedUp(10),
  });
  const { usage, nervous, brain } = link(decided);
  await callModelWithUsage({
    nervous,
    brain,
    method: 'misato.step',
    params: { sortieId: 'sortie-1', request: 'private sentinel' },
    timeoutMs: 1000,
  });
  // The month turns over and the budget has room again: the stored hops do not move.
  assert.equal(budgetUsedUp(0), false);
  const [stored] = usage.page().items;
  assert.deepEqual(stored!.decision, decided);
  assert.equal(stored!.decision!.hops[0]!.reason, 'local-budget-used-up');
  assert.equal(stored!.decision!.sortieId, 'sortie-1');
  assert.equal(JSON.stringify(stored).includes('private sentinel'), false);
});

test('a decision that is not a valid one is dropped, never stored', async () => {
  const { usage, nervous, brain } = link({ route: 'cloud', prompt: 'private sentinel' });
  await callModelWithUsage({ nervous, brain, method: 'misato.step', params: {}, timeoutMs: 1000 });
  const [stored] = usage.page().items;
  assert.equal(stored!.decision, undefined);
  assert.equal(JSON.stringify(stored).includes('private sentinel'), false);
});

test('a pilot whose name has an accent keeps its decision', () => {
  const d = decideRouteHops({ ...base, pilot: 'Perché 二号', route: 'cloud' });
  assert.deepEqual(parseRouteDecision(d), d);
  assert.equal(parseRouteDecision({ ...d, pilot: 'two\nlines' }), null);
});

test('watch work is local by a rule, so no choice of the owner is recorded for it', () => {
  const local = { observation: { ...observation, route: 'local' as const } };
  const who = { pilot: 'Misato', sortieId: 'sortie-1' };
  assert.equal(routed('misato.step', who, {}, local).decision?.hops[0]?.reason, 'local-by-owner-choice');
  assert.equal(routed('misato.step', who, { watch: { readOnly: true } }, local).decision, undefined);
});
