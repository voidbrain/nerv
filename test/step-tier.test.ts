// F-185-T25: a step's model tier. The one table that maps a tier to each agent's model, the highest tier of a batch, the
// tier as the index gives it, the steps a batch takes, and the River's data. Invented steps only.
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { riverPlan } from '../src/batch-river.ts';
import { CLOUD_MODELS } from '../src/cloud-models.ts';
import { readWorkGraphAnswer, type WorkGraphNode } from '../src/live-index.ts';
import { RUNNERS, runnerModels, type Runner } from '../src/queue-runs.ts';
import { cardRequest, parseStartBatchCard, QUEUE_PROMPT } from '../src/queue-start.ts';
import { freezeBatch } from '../src/queues.ts';
import { provideModelLists, type ListedModel } from '../src/runner-models.ts';
import {
  servedTiers,
  batchTier,
  coversModel,
  STEP_TIERS,
  TIER_MODELS,
  tierModel,
  type StepTier,
} from '../src/step-tier.ts';

const node = (n: number, tier?: StepTier | null, extra: Partial<WorkGraphNode> = {}): WorkGraphNode =>
  ({
    id: `alpha:F-001-T0${n}`,
    repo: 'alpha',
    stepId: `F-001-T0${n}`,
    parent: 'F-001',
    kind: 'step',
    title: `Invented step ${n}`,
    lane: 'agent',
    area: 'misc',
    state: 'available',
    status: 'planned',
    remainingHours: 1,
    dependsOn: [],
    category: 'code',
    placement: n,
    prs: [],
    block: null,
    ownerKind: null,
    ...(tier === undefined ? {} : { tier }),
    ...extra,
  }) as unknown as WorkGraphNode;
const ids = (...n: number[]) => n.map((i) => `alpha:F-001-T0${i}`);

const listed = (id: string, lifecycle: ListedModel['lifecycle']): ListedModel => ({
  id,
  name: id,
  line: 'invented',
  lifecycle,
  retiresAt: null,
  createdAt: '2030-01-01T00:00:00Z',
  effort: null,
  maxInputTokens: null,
  maxTokens: null,
});
afterEach(() => provideModelLists(() => ({})));

describe('F-185-T25 the table', () => {
  it('names a model the agent offers today for every tier it has', () => {
    for (const runner of RUNNERS)
      for (const [tier, model] of Object.entries(TIER_MODELS[runner])) {
        assert.ok(runnerModels(runner).includes(model), `${runner} ${tier}: ${model}`);
        assert.equal(tierModel(runner, tier as StepTier), model);
      }
  });

  it('maps Antigravity as the owner said, and Claude from small to strong', () => {
    const of = (runner: Runner) => STEP_TIERS.map((t) => tierModel(runner, t));
    assert.deepEqual(of('antigravity'), ['gemini-4-hydrogen-medium', 'gemini-4-neon-medium', 'gemini-4-carbon-high']);
    assert.deepEqual(of('claude'), ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-6']);
  });

  it('gives the agent’s default for a tier it has no model for', () => {
    assert.equal(tierModel('claude-sdk', 'strong'), 'default');
    assert.equal(tierModel('codex', 'small'), 'default');
    assert.equal(tierModel('opencode-local', 'strong'), 'default');
  });

  it('gives the agent’s default for a name that is retired or no longer listed', () => {
    const others = CLOUD_MODELS.filter((m) => m !== 'claude-opus-5-6').map((m) => listed(m, 'active'));
    const list = (models: ListedModel[]) =>
      provideModelLists(() => ({ claude: { at: '2030-01-01T00:00:00Z', models, seen: [] } }));
    list([...others, listed('claude-opus-5-6', 'retired')]);
    assert.equal(tierModel('claude', 'strong'), 'default');
    assert.equal(tierModel('claude', 'middle'), 'claude-sonnet-5-5');
    list(others);
    assert.equal(tierModel('claude', 'strong'), 'default');
    list([...others, listed('claude-opus-5-6', 'deprecated')]);
    assert.equal(tierModel('claude', 'strong'), 'claude-opus-5-6', 'one that still answers is used');
  });

  it('is within a Save of the agent’s default only, and only for that agent’s own table', () => {
    assert.ok(
      coversModel(
        { runner: 'claude', model: 'default', told: 'claude-opus-5-6' },
        { runner: 'claude', model: 'claude-opus-5-6' },
      ),
    );
    assert.ok(coversModel({ runner: 'claude', model: 'default', told: null }, { runner: 'claude', model: 'default' }));
    for (const [saved, used] of [
      [
        { runner: 'claude', model: 'claude-haiku-5-5', told: 'claude-opus-5-6' },
        { runner: 'claude', model: 'claude-opus-5-6' },
      ],
      [
        { runner: 'claude', model: 'claude-haiku-5-5', told: 'claude-opus-5-6' },
        { runner: 'claude', model: 'default' },
      ],
      [
        { runner: 'claude', model: 'default', told: 'claude-opus-5-6' },
        { runner: 'claude', model: 'claude-opus-5-5' },
      ],
      [
        { runner: 'claude', model: 'default', told: 'claude-opus-5-6' },
        { runner: 'codex', model: 'gpt-6-luna' },
      ],
      [
        { runner: 'claude', model: 'default', told: 'claude-opus-5-6' },
        { runner: 'claude', model: 'gpt-6-luna' },
      ],
      [
        { runner: 'opencode-local', model: 'default', told: null },
        { runner: 'opencode-local', model: 'invented:30b' },
      ],
      [
        { runner: 'claude', model: 'default', told: null },
        { runner: 'claude', model: 'claude-haiku-5-5' },
      ],
      [
        { runner: 'claude', model: 'default', told: 'claude-sonnet-5-5' },
        { runner: 'claude', model: 'claude-opus-5-6' },
      ],
      [
        { runner: 'claude', model: 'default', told: 'claude-opus-5-5' },
        { runner: 'claude', model: 'claude-haiku-5-5' },
      ],
    ] as const)
      assert.equal(coversModel(saved, used), false, JSON.stringify([saved, used]));
  });
});

describe('F-185-T25 the tier of a batch', () => {
  it('is the highest of its steps, null when none has one', () => {
    assert.equal(batchTier(['small', 'strong', 'middle']), 'strong');
    assert.equal(batchTier([null, 'small', undefined]), 'small');
    assert.equal(batchTier([null, undefined]), null);
    assert.equal(batchTier([]), null);
  });

  it('is read from the index; a word that is no tier is none', () => {
    const read = (tier: unknown) =>
      readWorkGraphAnswer({ version: 1, nodes: [{ id: 'alpha:F-001-T01', repo: 'alpha', tier }] }).nodes[0]!.tier;
    assert.deepEqual(STEP_TIERS.map(read), [...STEP_TIERS]);
    for (const other of [undefined, null, 'mid', 'STRONG', 3, ['strong'], 'constructor'])
      assert.equal(read(other), null);
  });

  it('a batch takes steps of one tier, and a step without one goes with any', () => {
    const none = { taken: new Set<string>() };
    const mixed = [node(1, 'small'), node(2, 'strong'), node(3), node(4, 'small'), node(5, null)];
    assert.deepEqual(freezeBatch(mixed, none), ids(1, 3, 4, 5));
    assert.deepEqual(freezeBatch([node(1), node(2, 'strong'), node(3, 'small')], none), ids(1, 2));
    assert.deepEqual(freezeBatch(mixed, { ...none, tier: 'strong' }), ids(2, 3, 5), 'the steps it goes on with');
    const plain = [node(1), node(2), node(3)];
    assert.deepEqual(freezeBatch(plain, none), ids(1, 2, 3));
  });
});

describe('F-185-T25 the River’s data', () => {
  it('gives each step its tier and the batch the highest one of the steps it runs', () => {
    const nodes = [node(1, 'strong'), node(2, 'middle'), node(3), node(4, 'small')];
    const current = new Map([
      [
        1,
        ids(1, 2, 3).map((step, i) => ({
          step,
          state: i === 0 ? ('skipped' as const) : ('open' as const),
          note: null,
        })),
      ],
    ]);
    const [now, after] = riverPlan(nodes, { queues: 1, current });
    assert.deepEqual(
      now!.steps.map((s) => s.tier),
      ['strong', 'middle', null],
    );
    assert.equal(now!.tier, 'middle', 'a skipped step sets nothing');
    assert.equal(after!.tier, 'strong');
    assert.equal(riverPlan([node(1)], { queues: 1 })[0]!.tier, null);
  });
});

describe('F-185-T25 the start card', () => {
  const card = (step: Record<string, unknown>) => ({
    queue: 1,
    batch: 2,
    frozen: '2030-01-08T09:00:00.000Z',
    template: QUEUE_PROMPT,
    steps: [{ step: 'alpha:F-001-T01', repo: 'alpha', runner: 'claude', model: 'default', ...step }],
  });
  it('takes a tier from the list only, and a card without one reads as before', () => {
    assert.deepEqual(parseStartBatchCard(card({})).steps[0], card({}).steps[0]);
    assert.equal(parseStartBatchCard(card({ tier: 'strong', model: 'claude-opus-5-6' })).steps[0]!.tier, 'strong');
    for (const tier of ['huge', null, 1]) assert.throws(() => parseStartBatchCard(card({ tier })), /tier is one of/);
  });
  it('says when the agent has no current model for the tier', () => {
    const said = (step: Record<string, unknown>, language: 'en' | 'it' = 'en') =>
      cardRequest(parseStartBatchCard(card(step)), language);
    assert.match(
      said({ runner: 'codex', tier: 'small' }),
      /codex has no current model for the small tier, so its default runs/,
    );
    assert.match(
      said({ runner: 'codex', tier: 'small' }, 'it'),
      /codex non ha un modello attuale per il livello piccolo/,
    );
    assert.doesNotMatch(said({ tier: 'strong', model: 'claude-opus-5-6' }), /no current model/);
    assert.doesNotMatch(said({}), /tier/);
  });
});

describe('F-185-T25 what the River reads beside a batch', () => {
  const step = (model: string, tier?: StepTier) => ({
    step: 'alpha:F-001-T01',
    repo: 'alpha',
    runner: 'claude' as const,
    model,
    ...(tier ? { tier } : {}),
  });
  it('is a started batch’s own card, and whether its Save said the words', () => {
    const live = { model: 'default', told: 'claude-opus-5-6' };
    assert.deepEqual(servedTiers({ state: 'approved', steps: [step('claude-opus-5-6', 'strong')] }, live), {
      card: { tier: 'strong', model: 'claude-opus-5-6' },
      told: true,
    });
    assert.deepEqual(servedTiers({ state: 'approved', steps: [step('default')] }, { ...live, told: null }), {
      card: { tier: null, model: 'default' },
      told: false,
    });
    assert.deepEqual(servedTiers({ state: 'proposed', steps: [step('default')] }, null), { told: true });
    assert.deepEqual(servedTiers(null, { model: 'claude-haiku-5-5', told: null }), { told: true });
  });
});
