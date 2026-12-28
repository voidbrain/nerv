// F-185-T31: Misato proposes a new queue or a change of one as an owner's card. Only the signed-in page or phone
// approves it, and a queue that changed since the card was made is left as it is. A real Store; invented queues only.
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { githubCardText } from '../src/needs-view.ts';
import type { QueueRun } from '../src/queue-runs.ts';
import { asAsked, bindQueueChange } from '../src/queue-ask.ts';
import { Store } from '../src/store.ts';

const stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) s.close();
});
const NOW = new Date('2030-01-08T09:00:00.000Z');
const run = (queue: number, extra: Partial<QueueRun> = {}): QueueRun => ({
  runner: 'claude',
  model: 'default',
  start: 'now',
  queue,
  ...extra,
});
const open = (runs: QueueRun[] = [run(1, { until: { steps: 1 } }), run(2)]) => {
  const store = new Store(':memory:');
  stores.push(store);
  store.queueNow = () => NOW;
  store.forecastSettings().save({ queues: runs.length, runs });
  return store;
};
/** Misato's call: prepared, then through the gate. */
const ask = async (store: Store, args: Record<string, unknown>) => {
  const sortie = store.ledger.openSortie('owner-chat', 'a queue', 'trusted');
  const proposal = await store.prepareProposal({ tool: 'queue.change', args, stage: 'production' }, sortie);
  return { args: proposal.args, ...store.runAction(sortie, proposal) };
};
const runs = (store: Store) => store.forecastSettings().get().runs;
const standing = (store: Store, queue: number) => {
  const s = store.queues().grants.standing(queue);
  return s && { runner: s.runner, model: s.model, steps: s.steps, until: s.until, state: s.state };
};

describe('F-185-T31 a queue asked for in chat', () => {
  it('a new queue waits for its card, and an approval on the page saves and approves that queue alone', async () => {
    const store = open();
    const asked = await ask(store, { runner: 'antigravity', jobs: 3 });
    assert.equal(asked.outcome, 'approval');
    assert.equal(store.forecastSettings().get().queues, 2, 'nothing is saved before the approval');
    assert.deepEqual(asked.args, {
      queue: 3,
      runner: 'antigravity',
      model: 'default',
      jobs: 3,
      told: 'gemini-4-carbon-high',
      was: null,
      grant: null,
    });
    const out = store.decide(asked.approvalId!, 'approve', 'dashboard');
    assert.deepEqual(out.result, { queue: 'Q-03', saved: true });
    assert.deepEqual(runs(store)?.[2], {
      runner: 'antigravity',
      model: 'default',
      start: 'now',
      queue: 3,
      until: { steps: 3 },
    });
    assert.deepEqual(standing(store, 3), {
      runner: 'antigravity',
      model: 'default',
      steps: 3,
      until: null,
      state: 'approved',
    });
    assert.equal(standing(store, 1), null, 'no other queue is approved with it');
    const set = store.db
      .prepare("SELECT a.source FROM approvals a JOIN actions x ON x.id = a.action_id WHERE x.tool = 'queue.set'")
      .all();
    assert.deepEqual(
      set.map((r) => r.source),
      ['owner-setting:card'],
    );
  });

  it('an agent, a model or a limit is changed, and the rest of the queue stays', async () => {
    const store = open([run(1, { until: { steps: 1 }, steps: ['F-001-T01'] })]);
    const change = async (args: Record<string, unknown>) => {
      const asked = await ask(store, { queue: 1, ...args });
      assert.equal(store.decide(asked.approvalId!, 'approve', 'dashboard').error, undefined);
      return runs(store)![0]!;
    };
    assert.deepEqual((await change({ jobs: 10 })).until, { steps: 10 });
    assert.deepEqual((await change({ until: '2030-01-09T07:00:00+01:00' })).until, {
      at: Date.parse('2030-01-09T06:00:00Z'),
    });
    const gemini = await change({ runner: 'antigravity', model: 'gemini-4-neon-medium' });
    assert.deepEqual([gemini.runner, gemini.model], ['antigravity', 'gemini-4-neon-medium']);
    assert.deepEqual(await change({ noLimit: true }), {
      runner: 'antigravity',
      model: 'gemini-4-neon-medium',
      start: 'now',
      queue: 1,
      steps: ['F-001-T01'],
    });
  });

  it('the same number of jobs again is a new approval, so a queue that used them up goes on', async () => {
    const store = open();
    for (const _ of [1, 2]) {
      const before = store.queues().grants.standing(1)?.id;
      const asked = await ask(store, { queue: 1, jobs: 1 });
      store.decide(asked.approvalId!, 'approve', 'dashboard');
      assert.notEqual(store.queues().grants.standing(1)!.id, before);
      store.queues().grants.endStanding(1, 'used up');
    }
  });

  it('only the signed-in page or phone approves it; anything else can only refuse', async () => {
    for (const source of [
      'api',
      'cli',
      'telegram',
      'panel:wall',
      'peer:other',
      'queue-supervisor',
      'owner-setting:page',
    ]) {
      const store = open();
      const asked = await ask(store, { queue: 1, jobs: 5 });
      assert.throws(() => store.decide(asked.approvalId!, 'approve', source), /only on the page or the phone/, source);
      assert.deepEqual(runs(store)?.[0]?.until, { steps: 1 });
      assert.equal(store.decide(asked.approvalId!, 'reject', source).decision, 'reject');
    }
  });

  it('another base neither asks for one here nor is asked for one', async () => {
    const store = open();
    const sortie = store.ledger.openSortie('owner-chat', 'a queue', 'trusted');
    const args = { base: 'other', tool: 'queue.change', args: { runner: 'claude' } };
    assert.throws(
      () => store.runAction(sortie, { tool: 'kaji.run', args, stage: 'production' }),
      /Only the owner sets a queue/,
    );
  });

  it('a queue that changed since the card was made is left as it is', async () => {
    const store = open();
    const asked = await ask(store, { queue: 1, jobs: 5 });
    store.forecastSettings().save({ queues: 2, runs: [run(1, { until: { steps: 2 } }), run(2)] });
    assert.match(String(store.decide(asked.approvalId!, 'approve', 'dashboard').error), /Q-01 changed since this card/);
    assert.deepEqual(runs(store)?.[0]?.until, { steps: 2 });
    const added = await ask(store, { runner: 'codex' });
    store.forecastSettings().save({ queues: 3, runs: [run(1), run(2), run(3)] });
    assert.match(String(store.decide(added.approvalId!, 'approve', 'dashboard').error), /Q-03 changed since this card/);
    assert.equal(store.forecastSettings().get().queues, 3);
  });

  it('what is missing or not offered is refused before a card, with what to ask or the list', async () => {
    const store = open();
    const refused = (args: Record<string, unknown>, why: RegExp) => assert.rejects(ask(store, args), why);
    await refused({}, /Ask which agent.*claude.*codex/);
    await refused({ runner: 'gemini' }, /runner is one of claude/);
    await refused({ runner: 'antigravity', model: 'opus' }, /antigravity offers: default, gemini/);
    await refused({ queue: 1, model: 'gemini-4-neon-medium' }, /claude offers: default/);
    await refused({ queue: 4, jobs: 2 }, /queues that are on: Q-01, Q-02/);
    await refused({ queue: 1 }, /Ask what to change/);
    await refused({ queue: 1, jobs: 2, noLimit: true }, /one limit/);
    await refused({ queue: 1, jobs: 0 }, /from 1 to 1000/);
    await refused({ queue: 1, until: '2030-01-08T08:00:00Z' }, /still to come/);
    await refused({ queue: 1, jobs: 2, was: null }, /not was/);
    assert.deepEqual(store.ledger.pendingApprovals(), []);
  });

  it('a card sent again asks for the same', () => {
    const store = open();
    for (const args of [
      { runner: 'codex', model: 'default', noLimit: true },
      { queue: 1, runner: 'claude', model: 'default', jobs: 4 },
    ])
      // prettier-ignore
      assert.deepEqual(asAsked({ ...bindQueueChange(store, args) }), args);
  });

  it('the card says what the queue will be and what it is now', () => {
    const store = open([run(1, { until: { steps: 1 } }), run(2, { runner: 'claude-sdk', capUsd: 20, capSince: 1 })]);
    const card = (args: Record<string, unknown>, language: 'en' | 'it') =>
      githubCardText('queue.change', { ...bindQueueChange(store, args) }, language);
    assert.equal(
      card({ queue: 1, jobs: 10 }, 'en'),
      "Changes Q-01: claude, default model, 10 jobs, then it stops. Now: claude, default model, 1 job, then it stops. A step's tier picks the model, up to claude-opus-5-6. Once approved it works with no further cards. Only the page or the phone approves it, as its Save; a number of jobs counts from then.",
    );
    assert.equal(
      card({ runner: 'codex' }, 'it'),
      'Aggiunge Q-03, che parte subito: codex, modello predefinito, nessun limite di job. Il livello di un passo sceglie il modello, fino a gpt-6-luna. Una volta approvata lavora senza altre carte. Si approva solo sulla pagina o sul telefono, come il suo Salva; un numero di job conta da allora.',
    );
  });

  it('the card names everything its approval allows, keeps or takes away', () => {
    const paid = { runner: 'claude-sdk', capUsd: 20, capSince: 1 } as const;
    const store = open([run(1, { steps: ['F-001-T01', 'F-001-T02'] }), run(2, paid), run(3, { verify: true })]);
    const card = (args: Record<string, unknown>, language: 'en' | 'it' = 'en') =>
      githubCardText('queue.change', { ...bindQueueChange(store, args) }, language)!;
    const day = 'at most $5.00 a day for all queues and lanes together';
    const capped = card({ queue: 2, jobs: 2 });
    assert.ok(capped.includes('Its own cap: up to $20.00 in all.') && capped.includes(day), capped);
    const free = card({ runner: 'claude-sdk', noLimit: true });
    assert.ok(free.includes('no job limit') && free.includes('It has no cap of its own.') && free.includes(day), free);
    assert.match(card({ runner: 'claude-sdk' }, 'it'), /Non ha un tetto suo\. .*al massimo \$5\.00 al giorno/);
    assert.match(card({ queue: 2, runner: 'claude' }), /Its cap of \$20\.00 ends\./);
    assert.doesNotMatch(card({ queue: 2, runner: 'claude' }), /Paid API/);
    assert.match(card({ queue: 1, jobs: 3 }), /It takes these steps first: F-001-T01, F-001-T02\./);
    assert.match(card({ queue: 3, jobs: 3 }), /It only verifies and closes implemented steps\./);
    const local = card({ runner: 'opencode-local' });
    assert.match(local, /Each of its batches still asks with a card of its own\./);
    assert.doesNotMatch(local, /no further cards/);
  });

  it('a new queue that would push out one set for later is refused before a card', async () => {
    const later = { runner: 'codex', model: 'default', start: NOW.getTime() + 3_600_000 } as const;
    const store = open(Array.from({ length: 7 }, (_, i) => run(i + 1)));
    const { runs: now } = store.forecastSettings().get();
    store.forecastSettings().save({ queues: 7, runs: [...now!, later] });
    await assert.rejects(ask(store, { runner: 'claude' }), /set for later/);
    assert.deepEqual(store.ledger.pendingApprovals(), []);
  });
});
