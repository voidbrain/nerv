// F-193-T06, second review: an answer about a plan is never lost, "Go on" is offered only where the part can go on, and
// the question says what the part really waits for. The real Store, ledger and piece turns; only the model is fake.
// Invented reminders, mails and plans; no network.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { OwnerDecision } from '../src/orchestration-owner-cards.ts';
import { pieceRunner, type PieceModelReply } from '../src/orchestration-turns.ts';
import { PlanCards } from '../src/plan-cards.ts';
import { pruneRetention } from '../src/retention.ts';
import { OWNER_SOURCE, Store } from '../src/store.ts';

const act = (tool: string, args: object = {}) => ({ action: { tool, args } });
const DRAFT = act('gmail.draft', { to: 'someone@example.test', subject: 'Hello', body: 'Neutral.' });
const LIST = act('reminders.list');
const DONE = { reply: 'Done.' };
type Decide = (d: { runId: string; chunkId: string; decision: OwnerDecision }) => Promise<unknown>;

async function planned(
  options: { coder: (object | PieceModelReply)[]; language?: 'en' | 'it'; config?: object },
  work: (t: {
    store: Store;
    run: string;
    calls: () => number;
    say: (...answers: (object | PieceModelReply)[]) => void;
    cards: PlanCards;
    logged: string[];
    clock: { now: number };
    /** The next `n` decisions fail before they change anything. */
    fail: (n: number) => void;
    decisions: string[];
    ask: () => { id: string; message: string; options: string[]; prompt: string } | undefined;
    pick: (id: OwnerDecision) => ReturnType<PlanCards['answer']>;
    settle: () => Promise<void>;
    /** Goes on at the runner itself, past what the question offers. */
    goOn: () => Promise<string>;
    restart: () => void;
    part: () => { status: string; reason: string | null };
  }) => Promise<void>,
) {
  const home = mkdtempSync(join(tmpdir(), 'nerv-plan-answers-'));
  writeFileSync(join(home, 'config.json'), JSON.stringify(options.config ?? {}));
  const store = new Store(join(home, 'nerv.sqlite'), undefined, { home });
  try {
    const item = `reminder:${store.add('Pack the bag', '2031-01-05T09:00:00.000Z').id}`;
    const sortieId = store.ledger.openSortie(OWNER_SOURCE, 'a large request', 'trusted');
    const run = store.orchestration.createRun({
      sortieId,
      plan: { pieces: [{ id: 'a', goal: 'Tell the shop.', dependsOn: [], items: [item], domain: 'agenda' }] },
    });
    let queue = [...options.coder];
    let calls = 0;
    let failing = 0;
    const logged: string[] = [];
    const decisions: string[] = [];
    const clock = { now: Date.parse('2030-01-10T10:00:00.000Z') };
    let going: Promise<unknown>[] = [];
    const make = () => {
      const runner = pieceRunner({
        store,
        pilots: () => [
          {
            id: 'p',
            name: 'Planner',
            domain: 'agenda',
            keywords: ['agenda'],
            model: 'invented:1b',
            stage: 'production',
          },
        ],
        model: async (ask) => {
          calls++;
          if (ask.role === 'reviewer') return { text: JSON.stringify({ verdict: 'approve', findings: 'Right.' }) };
          const next = queue.length > 1 ? queue.shift()! : queue[0]!;
          return 'error' in next ? (next as PieceModelReply) : { text: JSON.stringify(next) };
        },
        chunkWallTimeoutMs: 4000,
      });
      const decide: Decide = async (d) => {
        decisions.push(d.decision);
        if (failing > 0) {
          failing--;
          throw new Error('database is locked');
        }
        const run = runner.decide(d);
        going.push(run.catch(() => undefined));
        return run;
      };
      const cards = new PlanCards({
        store,
        language: () => options.language ?? 'en',
        decide,
        log: (line) => logged.push(line),
        now: () => clock.now,
      });
      return { runner, cards };
    };
    let { runner, cards } = make();
    assert.equal(await runner.run(run), 'blocked');
    cards.tick();
    const ask = () => {
      const [q] = store.dashboardHistory(new Date(0).toISOString()).questions;
      if (!q) return undefined;
      const { props } = q.surface as { props: { prompt: string; options: { id: string }[] } };
      return { id: q.id, message: q.message, prompt: props.prompt, options: props.options.map((o) => o.id) };
    };
    await work({
      store,
      run,
      calls: () => calls,
      say: (...answers) => void (queue = answers),
      get cards() {
        return cards;
      },
      logged,
      clock,
      fail: (n) => void (failing = n),
      decisions,
      ask,
      pick: (id) => cards.answer(ask()!.id, { optionIds: [id], other: null }),
      settle: async () => {
        await Promise.all(going);
        going = [];
        await new Promise((r) => setImmediate(r));
      },
      goOn: () => runner.decide({ runId: run, chunkId: 'a', decision: 'resume' }),
      restart: () => void ({ runner, cards } = make()),
      part: () => store.orchestration.run(run)!.chunks[0]!,
    });
  } finally {
    store.close();
    rmSync(home, { recursive: true, force: true });
  }
}
const cards = (store: Store) => store.db.prepare('SELECT count(*) AS n FROM orchestration_owner_cards').get()!.n;
const settledCards = (store: Store) =>
  store.db.prepare('SELECT count(*) AS n FROM orchestration_owner_cards WHERE settled IS NOT NULL').get()!.n;

test('F-193-T06: an answer that could not be carried out is kept and tried again with growing pauses', () =>
  planned({ coder: [LIST] }, async (t) => {
    assert.equal(t.part().reason, 'call_limit_reached');
    t.fail(3);
    t.say(DONE);
    assert.ok(t.pick('resume').ok);
    await t.settle();
    for (let i = 0; i < 20; i++) t.cards.tick();
    assert.equal(t.decisions.length, 1, 'not again at once');
    assert.equal(settledCards(t.store), 0, 'the answer is kept');
    assert.equal(t.part().status, 'blocked');
    const tries: number[] = [];
    const start = t.clock.now;
    while (t.part().status === 'blocked' && t.clock.now - start < 600_000) {
      t.clock.now += 250;
      const before = t.decisions.length;
      t.cards.tick();
      await t.settle();
      if (t.decisions.length > before) tries.push(t.clock.now - start);
    }
    assert.equal(tries.length, 3);
    assert.ok(tries[1]! - tries[0]! > tries[0]! && tries[2]! - tries[1]! > tries[1]! - tries[0]!, tries.join());
    assert.equal(t.store.orchestration.run(t.run)!.status, 'completed');
    t.cards.tick();
    assert.equal(settledCards(t.store), 1);
    assert.equal(cards(t.store), 1, 'and it was asked once');
    assert.equal(t.logged.length, 1, 'one line for one fault: ' + t.logged.join(' | '));
    assert.match(t.logged[0]!, /database is locked/);
  }));

test('F-193-T06: an answer that failed before a restart is carried out after it', () =>
  planned({ coder: [LIST] }, async (t) => {
    t.fail(1);
    assert.ok(t.pick('cancel_piece').ok);
    await t.settle();
    t.restart();
    t.cards.tick();
    await t.settle();
    t.cards.tick();
    assert.equal(t.part().status, 'cancelled');
    assert.equal(settledCards(t.store), 1);
  }));

test('F-193-T06: "Stop the whole plan" is settled only once the plan has stopped', () =>
  planned({ coder: [LIST] }, async (t) => {
    // Another part still runs: the runner has only begun to stop, and says so by an answer that changes nothing yet.
    const begun: string[] = [];
    const slow = new PlanCards({
      store: t.store,
      language: () => 'en',
      decide: async (d) => void begun.push(d.decision),
      log: (line) => t.logged.push(line),
      now: () => t.clock.now,
    });
    assert.ok(slow.answer(t.ask()!.id, { optionIds: ['cancel_run'], other: null }).ok);
    await t.settle();
    slow.tick();
    assert.equal(settledCards(t.store), 0);
    t.store.orchestration.setRunStatus(t.run, 'cancelled');
    slow.tick();
    assert.equal(settledCards(t.store), 1);
    assert.deepEqual([begun, t.logged], [['cancel_run'], []]);
  }));

test('F-193-T06: a part that used its model answers can go on: it has new ones', () =>
  planned({ coder: [LIST] }, async (t) => {
    assert.equal(t.part().reason, 'call_limit_reached');
    assert.deepEqual(t.ask()!.options, ['resume', 'cancel_piece', 'cancel_run']);
    t.say(DONE);
    assert.ok(t.pick('resume').ok);
    await t.settle();
    assert.equal(t.part().status, 'approved');
  }));

test('F-193-T06: a part that used all its actions stops again at the next one, so going on is not offered', () =>
  planned({ coder: [LIST] }, async (t) => {
    // Six actions in the first turn. The owner lets it go on, and the seventh is refused.
    assert.ok(t.pick('resume').ok);
    await t.settle();
    t.cards.tick();
    assert.equal(t.part().reason, 'action_limit_reached');
    const q = t.ask()!;
    assert.deepEqual(q.options, ['cancel_piece', 'cancel_run']);
    assert.match(q.message, /cannot go on: .*actions/);
    const done = () => t.store.db.prepare("SELECT count(*) AS n FROM events WHERE kind='action.done'").get()!.n;
    assert.equal(done(), 6);
    assert.equal(await t.goOn(), 'blocked');
    assert.deepEqual([t.part().reason, done()], ['action_limit_reached', 6]);
  }));

test('F-193-T06: a plan that used all its model answers stops again at once, so going on is not offered', () =>
  planned({ coder: [LIST] }, async (t) => {
    const first = t.ask()!;
    assert.ok(first.options.includes('resume'));
    while (t.store.orchestration.countModelCall(t.run));
    // This question was asked while there were some left: the answer says why it cannot be, and the question stays.
    const calls = t.calls();
    const no = t.pick('resume');
    assert.ok(!no.ok && /used all its model answers/.test(no.reason), JSON.stringify(no));
    assert.deepEqual([t.ask()!.id, t.decisions], [first.id, []]);
    assert.equal(await t.goOn(), 'blocked');
    assert.deepEqual([t.part().reason, t.calls()], ['plan_call_limit_reached', calls]);
    t.cards.tick();
    const next = t.ask()!;
    assert.deepEqual(next.options, ['cancel_piece', 'cancel_run']);
    assert.match(next.message, /cannot go on: .*model answers/);
    assert.ok(t.pick('cancel_piece').ok);
  }));

test('F-193-T06: at the cloud limit going on waits for room, and costs no call before', () =>
  planned(
    {
      coder: [{ error: 'Cloud route refused: the monthly limit.', cloudLimit: true }],
      config: {
        models: { cloud: { provider: 'anthropic', enabled: true, model: 'claude-haiku-4-5', monthlyLimitEur: 0.01 } },
      },
    },
    async (t) => {
      assert.equal(t.part().reason, 'cloud_limit_reached');
      const q = t.ask()!;
      assert.match(q.message + q.prompt, /1st/);
      const calls = t.calls();
      const no = t.pick('resume');
      assert.ok(!no.ok && /cloud/.test(no.reason), JSON.stringify(no));
      assert.deepEqual([t.ask()!.id, t.calls(), t.decisions], [q.id, calls, []]);
      // The owner turned the cloud route off, or the month is over: now it goes.
      writeFileSync(join(t.store.home!, 'config.json'), '{}');
      t.say(DONE);
      assert.ok(t.pick('resume').ok);
      await t.settle();
      assert.equal(t.part().status, 'approved');
    },
  ));

for (const [language, waits, first] of [
  ['en', /waits for your approval/, /Answer the approval card first/],
  ['it', /aspetta la tua approvazione/, /Rispondi prima alla richiesta di approvazione/],
] as const)
  test(`F-193-T06 (${language}): a part that waits for an approval card says so; going on before it makes no second card`, () =>
    planned({ coder: [DRAFT], language }, async (t) => {
      let sent = 0;
      Object.assign(t.store, { gmail: { draft: async () => ({ id: `d${++sent}` }) } });
      assert.equal(t.part().reason, 'owner_decision_required');
      const q = t.ask()!;
      assert.match(q.message, waits);
      assert.doesNotMatch(q.message, /reviewer asks|revisore chiede/);
      assert.match(q.prompt, first);
      const calls = t.calls();
      const no = t.pick('resume');
      assert.ok(!no.ok && first.test(no.reason), JSON.stringify(no));
      assert.equal(t.ask()!.id, q.id, 'the question stays');
      // Also at the runner itself: still one card, no call, nothing sent.
      assert.equal(await t.goOn(), 'blocked');
      t.cards.tick();
      assert.equal(t.store.approvals().length, 1);
      assert.deepEqual([t.calls(), sent], [calls, 0]);
      t.store.decide(t.store.approvals()[0]!.id, 'reject', 'owner');
      t.say(DONE);
      assert.ok(t.pick('resume').ok);
      await t.settle();
      assert.equal(t.part().status, 'approved');
      assert.deepEqual([t.store.approvals().length, sent], [0, 0]);
    }));

test('F-193-T06: a part stopped by a restart in the middle of a change is asked about once', () =>
  planned({ coder: [LIST] }, async (t) => {
    // The part goes on, and NERV stops while it changes something.
    const o = t.store.orchestration;
    o.resumePiece(t.run, 'a');
    o.move(t.run, 'a', 'coding');
    o.mutationStarted(t.run, 'a');
    t.restart();
    assert.equal(o.recover().blocked.length, 1);
    t.cards.tick();
    assert.equal(t.part().reason, 'interrupted_during_mutation');
    t.say(DONE);
    const asked = cards(t.store);
    assert.ok(t.pick('resume').ok);
    await t.settle();
    t.cards.tick();
    assert.equal(t.part().status, 'approved');
    assert.equal(cards(t.store), asked, 'no second question about the same change');
  }));

test('F-193-T06: the clean-up keeps a question that was read and still waits, and takes it once it is settled', () =>
  planned({ coder: [LIST] }, async (t) => {
    const { id } = t.ask()!;
    t.store.db.prepare('UPDATE deliveries SET read_at=? WHERE id=?').run('2020-01-01T00:00:00.000Z', id);
    await pruneRetention(t.store.db);
    assert.equal(t.ask()?.id, id);
    assert.ok(t.pick('cancel_run').ok);
    await t.settle();
    t.cards.tick();
    await pruneRetention(t.store.db);
    assert.equal(t.store.db.prepare('SELECT count(*) AS n FROM deliveries WHERE id=?').get(id)!.n, 0);
  }));
