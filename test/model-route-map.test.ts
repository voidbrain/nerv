import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildRoutingGraph, ROUTING_COLUMNS } from '../src/routing-graph.ts';
import { decideRouteHops } from '../src/route-decision.ts';
import { routeReason } from '../src/route-reasons.ts';
import type { UsageObservation, UsageRecord } from '../src/model-usage.ts';
import { modelRouteView, type ModelRouteWords } from '../src/model-route-map.ts';

const NOW = new Date('2026-12-30T12:00:00Z');
const TZ = 'Europe/Rome';

const EN_PLAIN: ModelRouteWords = {
  columns: { request: 'Request', pilot: 'Pilot', role: 'Role', route: 'Route', model: 'Model' },
  requests: { 'misato.step': 'question to Misato', 'consultant.advise': 'advice from a pilot' },
  roles: { misato: 'Misato', consultant: 'Consultant', casper: 'Casper' },
  routes: { local: 'local', cloud: 'cloud', subscription: 'subscription' },
  chosen: 'chosen',
  possible: 'possible',
  removed: 'not in settings',
  linkTo: 'to',
  links: 'Routing links',
  mapLabel: 'Model routing graph',
};

const IT_EVA: ModelRouteWords = {
  columns: { request: 'Richiesta', pilot: 'Pilota', role: 'Ruolo', route: 'Via', model: 'Modello' },
  requests: { 'misato.step': 'question to Misato', 'consultant.advise': 'advice from a pilot' },
  roles: { misato: 'Misato', consultant: 'Consulente', casper: 'Casper' },
  routes: { local: 'S² (locale)', cloud: 'Umbilical (cloud)', subscription: 'Umbilical (piano)' },
  chosen: 'attivo',
  possible: 'possibile',
  removed: 'non configurato',
  linkTo: 'verso',
  links: 'Collegamenti di instradamento',
  mapLabel: 'Grafo di instradamento MAGI',
};

const obs = (route: 'local' | 'cloud' | 'subscription', model: string): UsageObservation => ({
  route,
  requestedModel: model,
  returnedModel: model,
  inputTokens: 20,
  outputTokens: 10,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  durationMs: 15,
  outcome: 'success',
});

function fixtureGraph() {
  const records: UsageRecord[] = [
    {
      id: 'dec-newest',
      operation: 'consultant.advise',
      started: '2026-12-30T10:30:00.000Z',
      state: 'finished',
      observation: obs('cloud', 'claude-haiku-5-5'),
      cost: { status: 'unavailable' },
      decision: decideRouteHops({
        sortieId: 'sortie-2',
        request: 'consultant.advise',
        pilot: 'Print Master',
        role: 'consultant',
        route: 'cloud',
        model: 'claude-haiku-5-5',
        cloudEnabledForRole: true,
        selectedByCost: true,
      }),
    },
    {
      id: 'dec-older',
      operation: 'casper.verdict',
      started: '2026-12-30T09:15:00.000Z',
      state: 'finished',
      observation: obs('local', 'gemma4:12b'),
      cost: { status: 'unavailable' },
      decision: decideRouteHops({
        sortieId: 'sortie-1',
        request: 'casper.verdict',
        pilot: 'Casper',
        role: 'casper',
        route: 'local',
        model: 'gemma4:12b',
      }),
    },
    {
      id: 'dec-removed',
      operation: 'misato.step',
      started: '2026-12-29T18:00:00.000Z',
      state: 'finished',
      observation: obs('local', 'retired-model:7b'),
      cost: { status: 'unavailable' },
      decision: decideRouteHops({
        sortieId: 'sortie-0',
        request: 'misato.step',
        pilot: 'Misato',
        role: 'misato',
        route: 'local',
        model: 'retired-model:7b',
      }),
    },
  ];
  return buildRoutingGraph({
    models: {
      local: { baseUrl: 'http://127.0.0.1:11434/v1', model: 'gemma4:26b' },
      cloud: { provider: 'anthropic', enabled: true, model: 'claude-haiku-5-5', monthlyLimitEur: 10 },
      roles: {
        misato: { route: 'local', model: 'gemma4:26b' },
        casper: { model: 'gemma4:12b' },
        consultant: { route: 'cloud', model: 'claude-haiku-5-5' },
      },
    },
    pilots: [
      {
        id: 'printer',
        name: 'Print Master',
        domain: '3D printing',
        keywords: ['print'],
        model: 'gemma4:12b',
        stage: 'prototype',
      },
    ],
    records,
  });
}

test('F-158-T03: invalid or empty routing graph returns null', () => {
  assert.equal(modelRouteView(null, { lang: 'en', voice: 'plain', words: EN_PLAIN }), null);
  assert.equal(modelRouteView({ columns: {} }, { lang: 'en', voice: 'plain', words: EN_PLAIN }), null);
  assert.equal(
    modelRouteView(buildRoutingGraph({ models: {} }), { lang: 'en', voice: 'plain', words: EN_PLAIN }),
    null,
  );
});

test('F-158-T03: lays out the five columns strictly left to right without overlap', () => {
  const graph = buildRoutingGraph({
    models: {
      local: { baseUrl: 'http://127.0.0.1:11434/v1', model: 'gemma4:26b' },
      cloud: { provider: 'anthropic', enabled: true, model: 'claude-haiku-5-5', monthlyLimitEur: 10 },
      roles: {
        casper: { model: 'gemma4:12b' },
        consultant: { route: 'local', model: 'qwen3-coder:30b' },
      },
    },
  });
  const view = modelRouteView(graph, { lang: 'en', voice: 'plain', words: EN_PLAIN, now: NOW, timeZone: TZ })!;
  assert.ok(view);
  assert.deepEqual(
    view.columns.map((c) => c.id),
    [...ROUTING_COLUMNS],
  );
  const xs = ROUTING_COLUMNS.map((col) => {
    const colNodes = view.nodes.filter((n) => n.id.startsWith(`${col}:`));
    assert.ok(colNodes.length > 0, `column ${col} has nodes`);
    const x = colNodes[0]!.x;
    for (const n of colNodes) {
      assert.equal(n.x, x, `${n.id} shares column x`);
      assert.ok(n.y > 0 && n.y < 100, `${n.id} inside vertical bounds`);
      assert.equal(n.tone, 'neutral', 'unlit with no decisions');
    }
    return x;
  });
  for (let i = 1; i < xs.length; i++) assert.ok(xs[i]! > xs[i - 1]!, 'columns go left to right');
  assert.deepEqual(view.packets, []);
  assert.deepEqual(view.path, []);
  assert.deepEqual(view.choices, []);
  assert.ok(view.links.every((l) => l.tone === 'neutral' && l.state === 'possible'));
});

test('F-158-T03: lights the newest decision by default with routeReason per hop and packets', () => {
  const view = modelRouteView(fixtureGraph(), {
    lang: 'en',
    voice: 'plain',
    words: EN_PLAIN,
    now: NOW,
    timeZone: TZ,
  })!;
  assert.equal(view.activeId, 'dec-newest');
  assert.equal(view.removedModel, false);
  assert.deepEqual(
    view.nodes.filter((n) => n.tone === 'ok').map((n) => n.id),
    ['request:consultant.advise', 'pilot:Print Master', 'role:consultant', 'route:cloud', 'model:claude-haiku-5-5'],
  );
  const expectedRoleReason = routeReason('cloud-enabled-for-role', {
    model: 'claude-haiku-5-5',
    pilot: 'Print Master',
    lang: 'en',
    voice: 'plain',
  });
  const expectedModelReason = routeReason('cheapest-passing-model', {
    model: 'claude-haiku-5-5',
    pilot: 'Print Master',
    lang: 'en',
    voice: 'plain',
  });
  assert.deepEqual(
    view.path.map((s) => [s.column, s.label, s.reason, s.removed]),
    [
      ['request', 'advice from a pilot', '', false],
      ['pilot', 'Print Master', '', false],
      ['role', 'Consultant', '', false],
      ['route', 'cloud', expectedRoleReason, false],
      ['model', 'claude-haiku-5-5', expectedModelReason, false],
    ],
  );
  // Lit links sit last so SVG paints them over muted links, carrying the hop reason.
  const litLinks = view.links.filter((l) => l.tone === 'ok');
  assert.equal(litLinks.length, 4);
  assert.deepEqual(view.links.slice(-4), litLinks);
  assert.equal(litLinks.find((l) => l.from === 'role:consultant' && l.to === 'route:cloud')?.state, expectedRoleReason);
  assert.equal(
    litLinks.find((l) => l.from === 'route:cloud' && l.to === 'model:claude-haiku-5-5')?.state,
    expectedModelReason,
  );
  assert.deepEqual(view.packets, [
    { id: 'dec-newest:0', from: 'request:consultant.advise', to: 'pilot:Print Master' },
    { id: 'dec-newest:1', from: 'pilot:Print Master', to: 'role:consultant' },
    { id: 'dec-newest:2', from: 'role:consultant', to: 'route:cloud' },
    { id: 'dec-newest:3', from: 'route:cloud', to: 'model:claude-haiku-5-5' },
  ]);
  // The decision whose model is no longer in settings still shows in the list, and is not added to the map while unchosen.
  assert.equal(view.choices.length, 3);
  assert.equal(view.choices[2]?.id, 'dec-removed');
  assert.equal(view.choices[2]?.removedModel, true);
  assert.match(view.choices[2]!.label, /retired-model:7b \(not in settings\)$/);
  assert.equal(
    view.nodes.some((n) => n.id === 'model:retired-model:7b'),
    false,
  );
});

test('F-158-T03: choosing an older decision or Eva voice in Italian switches path, reasons and packets', () => {
  const view = modelRouteView(fixtureGraph(), {
    selectedDecisionId: 'dec-older',
    lang: 'it',
    voice: 'eva',
    words: IT_EVA,
    now: NOW,
    timeZone: TZ,
  })!;
  assert.equal(view.activeId, 'dec-older');
  const expected = routeReason('casper-always-local', {
    model: 'gemma4:12b',
    pilot: 'Casper',
    lang: 'it',
    voice: 'eva',
  });
  assert.equal(view.path.find((s) => s.column === 'route')?.label, 'S² (locale)');
  assert.equal(view.path.find((s) => s.column === 'route')?.reason, expected);
  assert.equal(view.path.find((s) => s.column === 'model')?.reason, expected);
  assert.equal(view.packets[0]?.id, 'dec-older:0');

  // An unknown decision id falls back to the newest decision.
  const fallback = modelRouteView(fixtureGraph(), {
    selectedDecisionId: 'missing-id',
    lang: 'en',
    voice: 'plain',
    words: EN_PLAIN,
    now: NOW,
    timeZone: TZ,
  })!;
  assert.equal(fallback.activeId, 'dec-newest');
});

test('F-158-T03: choosing a decision whose model is no longer in settings still lights its path and marks it', () => {
  const view = modelRouteView(fixtureGraph(), {
    selectedDecisionId: 'dec-removed',
    lang: 'en',
    voice: 'plain',
    words: EN_PLAIN,
    now: NOW,
    timeZone: TZ,
  })!;
  assert.equal(view.activeId, 'dec-removed');
  assert.equal(view.removedModel, true);
  const removedNode = view.nodes.find((n) => n.id === 'model:retired-model:7b');
  assert.ok(removedNode);
  assert.equal(removedNode.tone, 'warn');
  assert.equal(removedNode.state, 'not in settings');
  const removedLink = view.links.find((l) => l.from === 'route:local' && l.to === 'model:retired-model:7b');
  assert.ok(removedLink);
  assert.equal(removedLink.tone, 'warn');
  assert.equal(
    removedLink.state,
    routeReason('local-by-owner-choice', { model: 'retired-model:7b', pilot: 'Misato', lang: 'en', voice: 'plain' }),
  );
  const modelStep = view.path.find((s) => s.column === 'model');
  assert.equal(modelStep?.label, 'retired-model:7b');
  assert.equal(modelStep?.removed, true);
  assert.equal(modelStep?.reason, removedLink.state);
});

test('F-158-T03: height grows for tall columns and no backlog IDs appear in rendered text', () => {
  const graph = buildRoutingGraph({
    models: {
      local: { baseUrl: 'http://127.0.0.1:11434/v1', model: 'm1' },
      engines: ['m2', 'm3', 'm4', 'm5', 'm6'].map((model, i) => ({
        id: `eng-${i}`,
        provider: 'ollama' as const,
        baseUrl: 'http://127.0.0.1:11434/v1',
        locality: 'local' as const,
        model,
        enabled: true,
      })),
    },
  });
  const view = modelRouteView(graph, { lang: 'en', voice: 'plain', words: EN_PLAIN, now: NOW, timeZone: TZ })!;
  assert.ok(view.height > 256, `tall model column grows height (${view.height})`);
  assert.equal(/\b[BF]-\d{3}\b/.test(JSON.stringify(view)), false);
});
