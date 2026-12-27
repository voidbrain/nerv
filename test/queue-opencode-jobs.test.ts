// B-602-T03: a queue on opencode-local limited to N jobs started N jobs, and then asked for more with a card, batch after
// batch, as if it had no limit; its end time was ignored too. The real store, ledger and Save, with the job starts and
// the cards faked. Invented data only.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import type { WorkGraphNode } from '../src/live-index.ts';
import { startQueueStep, type StartStepParams } from '../src/queue-start.ts';
import type { PressedSave } from '../src/queue-setting.ts';
import { QueueSupervisor } from '../src/queue-supervisor.ts';
import { Store } from '../src/store.ts';

const id = (n: number) => `alpha:F-001-T0${n}`;
const node = (n: number): WorkGraphNode =>
  ({
    id: id(n),
    repo: 'alpha',
    stepId: `F-001-T0${n}`,
    kind: 'step',
    title: `Invented step ${n}`,
    lane: 'agent',
    state: 'available',
    status: 'planned',
    remainingHours: 1,
    dependsOn: [],
    category: 'code',
    runner: null,
    placement: n,
    prs: [],
    claim: null,
    block: null,
    ownerKind: null,
  }) as unknown as WorkGraphNode;
const NOW = new Date('2030-01-08T09:00:00.000Z');
const LATER = '2030-01-09T09:00:00.000Z';

const ends: (() => void)[] = [];
afterEach(() => ends.splice(0).forEach((end) => end()));

/** Queue 5 on opencode-local with a batch of three open steps. */
function queue() {
  const dir = mkdtempSync(join(tmpdir(), 'nerv-opencode-jobs-'));
  const store = new Store(join(dir, 'nerv.db'));
  ends.push(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  store.queueNow = () => NOW;
  const nodes = [1, 2, 3].map(node);
  const starts: StartStepParams[] = [];
  const cards: string[] = [];
  const clock = { now: NOW };
  const queues = store.queues();
  queues.freeze(
    5,
    nodes.map((n) => n.id),
    NOW,
  );
  const supervisor = new QueueSupervisor({
    db: store.db,
    settings: () => store.forecastSettings().get(),
    nodes: async () => nodes,
    repos: () => ['alpha'],
    queueRunner: () => ({ runner: 'claude', model: 'default' }),
    localModel: () => undefined,
    language: () => 'en',
    note: () => undefined,
    approval: (a) =>
      (store.db.prepare('SELECT decision, expires FROM approvals WHERE id = ?').get(a) as
        { decision: string | null; expires: string } | undefined) ?? null,
    // The owner's card, as the ledger holds it: asked, and approved at once.
    act: async ({ tool, args }) => {
      const n = cards.push('card');
      const at = NOW.toISOString();
      store.db
        .prepare(
          "INSERT OR IGNORE INTO sorties(id, source, title, trust, status, created) VALUES('s', 'queue', 'Queue', 'owner', 'open', ?)",
        )
        .run(at);
      store.db
        .prepare('INSERT INTO actions(id, sortie_id, tool, args, ballot, created) VALUES(?, ?, ?, ?, ?, ?)')
        .run(`x${n}`, 's', tool, JSON.stringify(args), '{}', at);
      store.db
        .prepare(
          "INSERT INTO approvals(id, action_id, card, expires, decision, decided) VALUES(?, ?, '{}', ?, 'approve', ?)",
        )
        .run(`card-${n}`, `x${n}`, LATER, at);
      return { approvalId: `card-${n}`, outcome: 'pending', reason: '' };
    },
    startStep: async (p) => {
      const start = () => ({ jobId: `job-${starts.push(p)}` });
      return startQueueStep({ db: store.db, grants: queues.grants, queues, count: 5, start }, p);
    },
    now: () => clock.now,
  });
  const save = (until: { steps: number } | { at: number }) => {
    const { queues: n = 0, runs = [], ...rest } = store.forecastSettings().get();
    const run = { runner: 'opencode-local' as const, model: 'default', start: 'now' as const, until };
    const drawn: PressedSave[] = [{ queue: 5, grant: null, agent: 'opencode-local' }];
    store.saveQueueSetting(
      {
        queues: 5,
        runs: [run],
        seen: { ...rest, ...(n ? { queues: n } : {}), ...(runs.length ? { runs } : {}) },
        save: drawn,
      },
      'page',
    );
  };
  return {
    clock,
    queues,
    starts,
    cards,
    supervisor,
    save,
    status: () => supervisor.status().find((s) => s.queue === 5)!,
  };
}

describe('B-602-T03 a queue on opencode-local limited to its jobs', () => {
  it('starts its jobs on a card, then waits for a Save, and makes no other card', async () => {
    const h = queue();
    h.save({ steps: 1 });
    await h.supervisor.tick();
    assert.equal(h.cards.length, 1, 'a card for the batch');
    assert.ok(h.queues.grants.approve(5, 1, 'card-1', NOW));
    await h.supervisor.tick();
    assert.equal(h.starts.length, 1, 'one job starts');
    h.queues.grants.endJob('job-1', 'ended', 'done', NOW);
    for (let pass = 0; pass < 3; pass++) {
      await h.supervisor.tick();
      assert.equal(h.starts.length, 1, 'no other job starts');
      assert.equal(h.cards.length, 1, 'and no other card is made');
    }
    assert.deepEqual(h.status().causes, ['approval-limit']);
    assert.match(h.status().wait!, /jobs are used up/);
  });

  it('a Save gives new jobs, and the batch card approved before it counts for none of them', async () => {
    const h = queue();
    h.save({ steps: 1 });
    await h.supervisor.tick();
    assert.ok(h.queues.grants.approve(5, 1, 'card-1', NOW));
    await h.supervisor.tick();
    h.queues.grants.endJob('job-1', 'ended', 'done', NOW);
    await h.supervisor.tick();
    h.save({ steps: 1 });
    assert.equal(h.queues.grants.approve(5, 1, 'card-1', NOW), false, 'the old card does nothing');
    await h.supervisor.tick();
    assert.equal(h.starts.length, 1, 'no job starts under the old card');
    assert.equal(h.cards.length, 2, 'the new run asks with a card of its own');
  });

  it('a Save of the same setting while jobs are left goes on with the run: its card, and its count', async () => {
    const h = queue();
    h.save({ steps: 2 });
    await h.supervisor.tick();
    assert.ok(h.queues.grants.approve(5, 1, 'card-1', NOW));
    await h.supervisor.tick();
    h.save({ steps: 2 });
    h.queues.grants.endJob('job-1', 'ended', 'done', NOW);
    await h.supervisor.tick();
    assert.equal(h.starts.length, 2, 'the approved batch goes on');
    h.queues.grants.endJob('job-2', 'ended', 'done', NOW);
    await h.supervisor.tick();
    assert.equal(h.starts.length, 2, 'two jobs in all');
    assert.equal(h.cards.length, 1, 'no second card');
  });

  it('past the run end no job starts and no card is made', async () => {
    const h = queue();
    h.save({ at: Date.parse('2030-01-08T09:30:00.000Z') });
    h.clock.now = new Date('2030-01-08T10:00:00.000Z');
    await h.supervisor.tick();
    assert.equal(h.cards.length, 0);
    assert.equal(h.starts.length, 0);
    assert.match(h.status().wait!, /end passed/);
  });
});
