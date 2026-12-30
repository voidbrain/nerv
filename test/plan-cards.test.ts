// F-193-T06: a blocked part of a plan reaches the owner as an inbox question with three choices, in his language, once
// per stop, also across a restart; his answer is carried out once, and a question that no longer waits leaves the page.
// The real Store and the plan runner; invented plans, no model.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ItemLockManager } from '../src/item-locks.ts';
import { ModelBudget } from '../src/model-budget.ts';
import { OrchestrationRunner, type PieceTurn } from '../src/orchestration-runner.ts';
import type { StopReason } from '../src/orchestration-store.ts';
import { PlanCards } from '../src/plan-cards.ts';
import { Runtime } from '../src/runtime.ts';
import { Store } from '../src/store.ts';

const GOAL = 'Rename the two neutral lists';
const plan = (goal = GOAL) => ({ pieces: [{ id: 'a', goal, dependsOn: [], items: [], domain: 'fpv' }] });
const pick = (id: string) => ({ optionIds: [id], other: null });

/** A store on a file, a plan whose part stops `stops` times and is then approved, and the cards over both. */
async function stopped(
  work: (t: {
    store: Store;
    run: string;
    cards: PlanCards;
    logged: string[];
    again: () => { store: Store; cards: PlanCards };
    settle: () => Promise<void>;
  }) => Promise<void>,
  options: { language?: 'en' | 'it'; stops?: number; reason?: StopReason; goal?: string; notes?: string } = {},
) {
  const home = mkdtempSync(join(tmpdir(), 'nerv-plan-cards-'));
  const { language = 'en', stops = 1, reason = 'review_budget_exhausted' } = options;
  const logged: string[] = [];
  const decided: Promise<unknown>[] = [];
  const stores: Store[] = [];
  let attempts = 0;
  const open = () => {
    const store = new Store(join(home, 'nerv.sqlite'));
    stores.push(store);
    const runner = new OrchestrationRunner({
      store: store.orchestration,
      locks: new ItemLockManager(),
      budget: new ModelBudget({ default: 2 }),
      model: 'local-model',
      chunkWallTimeoutMs: 2000,
      execute: async (turn: PieceTurn) => {
        attempts++;
        turn.move('reviewing', { handoff: { from: 'coder', to: 'reviewer', summary: `Result ${attempts}` } });
        if (attempts > stops)
          return turn.move('approved', {
            handoff: { from: 'reviewer', to: 'coder', verdict: 'approve', summary: 'Good.' },
          });
        turn.move('blocked', {
          reason,
          handoff: { from: 'reviewer', to: 'owner', summary: options.notes ?? 'One name is still wrong.' },
        });
      },
    });
    const cards = new PlanCards({
      store,
      language: () => language,
      decide: (d) => {
        const done = runner.decide(d);
        decided.push(done.catch(() => undefined));
        return done;
      },
      log: (line) => logged.push(line),
    });
    return { store, runner, cards };
  };
  try {
    const { store, runner, cards } = open();
    const run = store.orchestration.createRun({ sortieId: 's1', plan: plan(options.goal) });
    assert.equal(await runner.run(run), 'blocked');
    const settle = async () => void (await Promise.all(decided));
    await work({ store, run, cards, logged, again: open, settle });
  } finally {
    for (const s of stores) s.close();
    rmSync(home, { recursive: true, force: true });
  }
}
const questions = (store: Store) => store.dashboardHistory(new Date(0).toISOString()).questions;
const part = (store: Store, run: string) => store.orchestration.run(run)!.chunks[0]!.status;

test('F-193-T06: a stopped part becomes one question with its goal, why, last result, notes and three choices', () =>
  stopped(async ({ store, cards }) => {
    cards.tick();
    cards.tick();
    const [q, ...more] = questions(store);
    assert.deepEqual(more, [], 'one question for one stop');
    for (const words of [GOAL, 'the review rounds are used up', 'Result 1', 'One name is still wrong.'])
      assert.ok(q!.message.includes(words), words);
    const { component, props } = q!.surface as {
      component: string;
      props: { prompt: string; options: { id: string; label: string }[] };
    };
    assert.equal(component, 'nerv-choice-card');
    assert.equal(props.prompt, 'How should NERV go on?', 'the text above it says the rest, once');
    assert.deepEqual(
      props.options.map((o) => o.id),
      ['resume', 'cancel_piece', 'cancel_run'],
    );
    // The owner's words: no record number, no name from the code.
    assert.doesNotMatch(q!.message + JSON.stringify([props.prompt, props.options.map((o) => o.label)]), /[FB]-\d|_/);
  }));

test('a stopped part of a plan about a picture is named by its number alone', () =>
  stopped(
    async ({ store, cards }) => {
      store.ledger.note('s1', 'misato.request', { text: 'x', kept: 'picture', route: 'local' });
      cards.tick();
      const [q] = questions(store);
      for (const words of [GOAL, 'Result 1', 'ZAFFERANO']) assert.ok(!JSON.stringify(q).includes(words), words);
      assert.match(q!.message, /S-S1\b/);
      assert.match(q!.message, /the review rounds are used up/);
    },
    { notes: 'Dice ZAFFERANO.' },
  ));

test('F-193-T06: the question is in Italian for an Italian owner', () =>
  stopped(
    async ({ store, cards }) => {
      cards.tick();
      const [q] = questions(store);
      const { props } = q!.surface as { props: { title: string; options: { label: string }[] } };
      assert.match(props.title, /aspetta una tua decisione/);
      assert.deepEqual(
        props.options.map((o) => o.label),
        ['Riprendi questa parte', 'Lascia fuori questa parte', 'Ferma tutto il piano'],
      );
      assert.match(q!.message, /i giri di revisione sono finiti/);
    },
    { language: 'it' },
  ));

test('F-193-T06: a restart sends no question again; a new stop of the same part is a new question', () =>
  stopped(
    async ({ store, run, cards, again, settle }) => {
      cards.tick();
      const first = questions(store)[0]!.id;
      const later = again();
      later.cards.tick();
      assert.deepEqual(
        questions(later.store).map((q) => q.id),
        [first],
      );
      assert.ok(later.cards.answer(first, pick('resume')).ok);
      await settle();
      later.cards.tick();
      assert.equal(part(later.store, run), 'blocked');
      assert.equal(questions(later.store).length, 1);
      assert.notEqual(questions(later.store)[0]!.id, first);
    },
    { stops: 2 },
  ));

test('F-193-T06: the answer is carried out once, and the question leaves the page', () =>
  stopped(async ({ store, run, cards, settle }) => {
    cards.tick();
    const { id } = questions(store)[0]!;
    assert.equal(cards.answer(id, pick('something_else')).ok, false);
    assert.equal(part(store, run), 'blocked', 'an answer that is no choice decides nothing');
    assert.ok(cards.answer(id, pick('resume')).ok);
    assert.deepEqual(questions(store), []);
    await settle();
    assert.equal(store.orchestration.run(run)!.status, 'completed');
    assert.equal(cards.answer(id, pick('cancel_run')).ok, false);
    assert.equal(store.orchestration.run(run)!.status, 'completed');
  }));

test('F-193-T06: an answer kept just before NERV stopped is carried out at the next start', () =>
  stopped(async ({ store, run, cards, again, settle }) => {
    cards.tick();
    assert.ok(store.inboxAnswer(questions(store)[0]!.id, pick('cancel_piece')).ok);
    const later = again();
    later.cards.tick();
    later.cards.tick();
    await settle();
    assert.equal(part(later.store, run), 'cancelled');
    assert.deepEqual(questions(later.store), []);
  }));

test('F-193-T06: a plan stopped elsewhere takes its question away, and a late answer says so', () =>
  stopped(async ({ store, run, cards, logged }) => {
    cards.tick();
    const { id } = questions(store)[0]!;
    store.orchestration.setRunStatus(run, 'cancelled');
    const late = cards.answer(id, pick('resume'));
    assert.ok(!late.ok && late.error === 'answered');
    assert.match(late.reason, /no longer waits/);
    assert.deepEqual(questions(store), []);
    assert.deepEqual(logged, []);
  }));

test('F-193-T06: very long texts are cut to what a question may hold', () =>
  stopped(
    async ({ store, cards, logged }) => {
      cards.tick();
      const [q] = questions(store);
      assert.ok(q, logged.join());
      assert.ok(q.message.length <= 4000);
      assert.match(q.message, /…/);
      assert.match(q.message, /The review rounds|the review rounds/, 'why it stopped is never cut away');
    },
    { goal: 'g'.repeat(900), notes: 'n'.repeat(30_000) },
  ));

test('F-193-T06: another inbox question is answered as before', () =>
  stopped(async ({ store, cards }) => {
    const surface = {
      version: 1,
      component: 'nerv-choice-card',
      props: {
        title: 'Which?',
        prompt: 'Pick one.',
        multiple: false,
        allowOther: false,
        options: [
          { id: 'x', label: 'X' },
          { id: 'y', label: 'Y' },
        ],
      },
    };
    const { id } = store.addInboxQuestion('A neutral question.', surface);
    assert.ok(questions(store).some((q) => q.id === id));
    assert.ok(cards.answer(id, pick('x')).ok);
    assert.ok(!questions(store).some((q) => q.id === id));
  }));

test('F-193-T06: the running service asks and carries the answer out', { timeout: 60_000 }, async () => {
  const home = mkdtempSync(join(tmpdir(), 'nerv-plan-service-'));
  const file = join(home, 'nerv.sqlite');
  writeFileSync(join(home, 'config.json'), JSON.stringify({ language: 'it' }));
  let run: string;
  {
    const store = new Store(file);
    run = store.orchestration.createRun({ sortieId: 's1', plan: plan() });
    store.orchestration.setRunStatus(run, 'running');
    store.orchestration.move(run, 'a', 'queued');
    store.orchestration.move(run, 'a', 'blocked', {
      reason: 'owner_decision_required',
      handoff: { from: 'coordinator', to: 'owner', summary: 'stopped' },
    });
    store.orchestration.setRunStatus(run, 'blocked');
    store.close();
  }
  const runtime = new Runtime(file, undefined, home);
  try {
    await runtime.ready();
    const waiting = async () =>
      ((await runtime.dashboardHistory(new Date(0).toISOString())) as { questions: { id: string }[] }).questions;
    const end = Date.now() + 15_000;
    while (!(await waiting()).length && Date.now() < end) await new Promise((r) => setTimeout(r, 100));
    const [q] = await waiting();
    assert.ok(q, 'the service asked by itself');
    assert.ok((await runtime.inboxAnswer(q.id, pick('cancel_run'))).ok);
    assert.deepEqual(await waiting(), []);
  } finally {
    await runtime.close();
  }
  const store = new Store(file);
  assert.equal(store.orchestration.run(run)!.status, 'cancelled');
  store.close();
  rmSync(home, { recursive: true, force: true });
});
