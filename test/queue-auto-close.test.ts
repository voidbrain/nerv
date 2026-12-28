// F-185-T37: every batch end waited for an agent session to write the report and the sweep before the freeze gate let the
// next batch start. NERV now closes a finished batch from its own data, then freezes the next. Across the join: queue
// store → supervisor → closing → freeze gate. Invented repos and steps.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { LEDGER_SCHEMA } from '../src/ledger.ts';
import { closeBatch } from '../src/queue-close.ts';
import { DEFAULT_QUEUE_RUNNER } from '../src/queue-runs.ts';
import { QueueStore } from '../src/queue-store.ts';
import type { QueueNext } from '../src/queue-store.ts';
import type { QueueJob } from '../src/queue-grants.ts';
import type { WorkGraphNode } from '../src/live-index.ts';
import { QueueSupervisor } from '../src/queue-supervisor.ts';
import { sweepProposal, type StepEvidence } from '../src/queue-sweep.ts';

const A = 'alpha:F-001-T01';
const B = 'alpha:F-001-T02';
const C = 'alpha:F-001-T03';
const NEXT = 'alpha:F-002-T01';

const merged: StepEvidence = {
  task: { acceptance: ['It works.'] },
  pr: { state: 'MERGED', mergeCommit: 'abcdef1234567' },
  runs: [
    {
      databaseId: 9,
      workflowName: 'CI',
      status: 'completed',
      conclusion: 'success',
      attempt: 1,
      event: 'push',
      headBranch: 'main',
    },
  ],
};
const inReview: StepEvidence = {
  task: { acceptance: ['It works.'] },
  pr: { state: 'OPEN', mergeCommit: null },
  runs: null,
};

function world(evidence: Map<string, StepEvidence>, next?: (queue: number) => Promise<QueueNext>) {
  const db = new DatabaseSync(':memory:');
  let nodes: WorkGraphNode[] = [];
  let queues = 1;
  const q = new QueueStore(db);
  const clock = new Date('2030-01-08T10:00:00Z');
  let now = clock;
  let asked = 0;
  const supervisor = new QueueSupervisor({
    db,
    settings: () => ({ queues }),
    nodes: async () => nodes,
    repos: () => ['alpha'],
    queueRunner: () => DEFAULT_QUEUE_RUNNER,
    localModel: () => undefined,
    language: () => 'en',
    note: () => undefined,
    approval: () => null,
    act: async () => ({ approvalId: 'ap-1', outcome: 'approval', reason: 'invented' }),
    startStep: async () => ({ state: 'failed', reason: 'not in this test' }),
    timeZone: () => 'UTC',
    sweepEvidence: () => evidence,
    next: async (queue): Promise<QueueNext> => {
      asked++;
      if (next) return next(queue);
      const batch = q.freeze(queue, [NEXT], clock);
      return { frozen: true, batch, note: `batch ${batch.batch} frozen: 1 steps.` };
    },
    now: () => now,
  });
  return {
    q,
    supervisor,
    clock,
    asked: () => asked,
    setNodes: (n: WorkGraphNode[]) => {
      nodes = n;
    },
    setQueues: (n: number) => {
      queues = n;
    },
    later: (ms: number) => {
      now = new Date(now.getTime() + ms);
    },
  };
}

describe('F-185-T37 NERV closes a finished batch by itself', () => {
  it('writes the report and the sweep from queue data, then the next batch freezes with no CLI call', async () => {
    const w = world(
      new Map([
        [A, merged],
        [B, inReview],
      ]),
    );
    w.q.freeze(1, [A, B, C], new Date('2030-01-08T09:00:00Z'));
    w.q.progress(1, A, { state: 'done', pr: 7 }, w.clock);
    w.q.progress(1, B, { state: 'done', pr: 8 }, w.clock);
    w.q.progress(1, C, { state: 'skipped', note: 'owner question: which runner?' }, w.clock);
    await w.supervisor.tick();
    const first = w.q.closing(1, 1)!;
    assert.notEqual(first.sweep, 'open');
    assert.match(first.report!, /## Landed[\s\S]*alpha:F-001-T01 · #7 · merged/);
    assert.match(first.report!, /alpha:F-001-T02 · #8 · in review/);
    assert.match(first.report!, /## Waiting on the owner\n- alpha:F-001-T03 · skipped: owner question/);
    assert.match(first.sweep === 'skipped' ? first.note! : '', /close alpha:F-001-T01/);
    assert.equal(w.q.current(1)!.batch, 2, 'the next batch is frozen');
    assert.deepEqual(
      w.q.current(1)!.steps.map((s) => s.step),
      [NEXT],
    );
  });

  it('records "nothing to close" when no step closes', async () => {
    const w = world(new Map());
    w.q.freeze(1, [A], new Date('2030-01-08T09:00:00Z'));
    w.q.progress(1, A, { state: 'skipped', note: 'needs the live service' }, w.clock);
    await w.supervisor.tick();
    assert.equal(w.q.closing(1, 1)!.note, 'sweep: nothing to close');
    assert.equal(w.q.current(1)!.batch, 2);
  });

  it('keeps a closing an agent wrote first, and is idempotent', async () => {
    const w = world(new Map([[A, merged]]));
    w.q.freeze(1, [A], new Date('2030-01-08T09:00:00Z'));
    w.q.progress(1, A, { state: 'done', pr: 7 }, w.clock);
    const text = '## Landed\nby the agent\n## Failed\n## Waiting on the owner\n## Next batch';
    w.q.report(1, text, w.clock);
    w.q.sweep(1, 'done', 'PR #9', w.clock);
    await w.supervisor.tick();
    const closing = w.q.closing(1, 1)!;
    assert.equal(closing.report, text);
    assert.equal(closing.note, 'PR #9');
    assert.equal(w.q.current(1)!.batch, 2);
    await w.supervisor.tick();
    assert.equal(w.q.current(1)!.batch, 2, 'a second pass changes nothing');
  });

  it('closes nothing while a step is open or the queue is paused (the freeze waits)', async () => {
    const w = world(new Map());
    w.q.freeze(1, [A, B], new Date('2030-01-08T09:00:00Z'));
    w.q.progress(1, A, { state: 'done', pr: 7 }, w.clock);
    await w.supervisor.tick();
    assert.equal(w.q.closing(1, 1)!.report, null);
    w.q.progress(1, B, { state: 'skipped', note: 'later' }, w.clock);
    w.q.setControl(1, 'paused', w.clock);
    await w.supervisor.tick();
    assert.notEqual(w.q.closing(1, 1)!.report, null, 'the closing is written');
    assert.equal(w.q.current(1)!.batch, 1, 'a paused queue freezes no next batch');
  });

  it('names the next batch the freeze made under Next batch', async () => {
    const w = world(new Map([[A, merged]]));
    w.q.freeze(1, [A], new Date('2030-01-08T09:00:00Z'));
    w.q.progress(1, A, { state: 'done', pr: 7 }, w.clock);
    await w.supervisor.tick();
    assert.match(w.q.closing(1, 1)!.report!, /## Next batch\nbatch 2 frozen: 1 steps\. Steps: alpha:F-002-T01\./);
  });

  it('backs off while nothing can start, instead of asking the live index every pass', async () => {
    const w = world(new Map(), async () => ({ frozen: false, batch: null, note: 'no step can start now.' }));
    w.q.freeze(1, [A], new Date('2030-01-08T09:00:00Z'));
    w.q.progress(1, A, { state: 'skipped', note: 'later' }, w.clock);
    await w.supervisor.tick();
    assert.equal(w.asked(), 1);
    assert.match(w.q.closing(1, 1)!.report!, /## Next batch\nno step can start now\./);
    w.later(60_000);
    await w.supervisor.tick();
    assert.equal(w.asked(), 1, 'a pass a minute later does not ask again');
    w.later(5 * 60_000);
    await w.supervisor.tick();
    assert.equal(w.asked(), 2, 'it asks again once the wait is over');
    w.later(6 * 60_000);
    await w.supervisor.tick();
    assert.equal(w.asked(), 2, 'the wait doubles');
  });

  // Review of #2027: the wait clears when the work graph changes, on Resume and when the queue count rises, so a
  // queue whose freeze found nothing starts within one pass of a step becoming startable, not up to an hour later.
  const nothing = async (): Promise<QueueNext> => ({ frozen: false, batch: null, note: 'no step can start now.' });
  const startable = (id: string) => ({ id, agentReady: true }) as WorkGraphNode;
  const waiting = async () => {
    const w = world(new Map(), nothing);
    w.q.freeze(1, [A], new Date('2030-01-08T09:00:00Z'));
    w.q.progress(1, A, { state: 'skipped', note: 'later' }, w.clock);
    await w.supervisor.tick();
    assert.equal(w.asked(), 1);
    w.later(60_000);
    await w.supervisor.tick();
    assert.equal(w.asked(), 1, 'nothing changed: it waits');
    return w;
  };

  it('asks again in the next pass once a step becomes startable', async () => {
    const w = await waiting();
    w.setNodes([startable(NEXT)]);
    w.later(60_000);
    await w.supervisor.tick();
    assert.equal(w.asked(), 2, 'the graph changed: it asks at once');
    w.later(60_000);
    await w.supervisor.tick();
    assert.equal(w.asked(), 2, 'the same graph again: it waits');
  });

  it('asks again on Resume', async () => {
    const w = await waiting();
    w.q.setControl(1, 'paused', w.clock);
    await w.supervisor.tick();
    await w.supervisor.control(1, 'resume');
    assert.equal(w.asked(), 2);
  });

  it('asks again when the queue count rises', async () => {
    const w = await waiting();
    w.setQueues(2);
    w.later(60_000);
    await w.supervisor.tick();
    assert.equal(w.asked(), 2);
  });

  it('says the next batch could not start, with the error, apart from the closing', async () => {
    const w = world(new Map(), async () => {
      throw new Error('live index unreadable');
    });
    w.q.freeze(1, [A], new Date('2030-01-08T09:00:00Z'));
    w.q.progress(1, A, { state: 'skipped', note: 'later' }, w.clock);
    const said: string[] = [];
    const err = console.error;
    console.error = (...a: unknown[]) => void said.push(a.join(' '));
    try {
      await w.supervisor.tick();
    } finally {
      console.error = err;
    }
    assert.notEqual(w.q.closing(1, 1)!.report, null, 'the closing is written');
    const line = said.find((l) => l.includes('next batch'));
    assert.match(line ?? '', /closed batch 1 but could not start the next batch: live index unreadable/);
    assert.ok(!said.some((l) => l.includes('could not close batch')), 'the closing did not fail');
  });
});

describe('F-185-T37 the automatic report', () => {
  const settled = (steps: [string, { state: 'done'; pr: number } | { state: 'skipped'; note: string }][]) => {
    const q = new QueueStore(new DatabaseSync(':memory:'));
    const at = new Date('2030-01-08T09:00:00Z');
    q.freeze(
      1,
      steps.map(([s]) => s),
      at,
    );
    for (const [s, p] of steps) q.progress(1, s, p, at);
    return q.current(1)!;
  };
  const report = (b: ReturnType<typeof settled>, ev: Map<string, StepEvidence>) =>
    closeBatch(b, sweepProposal(b, ev), ev, []).report;

  it('lists a PR closed without merging under Failed, not in review', () => {
    const closed: StepEvidence = { ...inReview, pr: { state: 'CLOSED', mergeCommit: null } };
    const b = settled([[A, { state: 'done', pr: 7 }]]);
    const text = report(b, new Map([[A, closed]]));
    assert.match(text, /## Landed\n- none/);
    assert.match(text, /## Failed\n- alpha:F-001-T01 · #7 · closed without merging/);
  });

  it('B-516-T13: a done step whose PR did not open waits on the owner, with why and where its work is', async () => {
    const db = new DatabaseSync(':memory:');
    db.exec(LEDGER_SCHEMA);
    db.exec('PRAGMA foreign_keys = OFF');
    const action = db.prepare(
      'INSERT INTO actions(id, sortie_id, tool, args, ballot, created) VALUES(?, ?, ?, ?, ?, ?)',
    );
    const event = db.prepare('INSERT INTO events(sortie_id, action_id, kind, payload, created) VALUES(?, ?, ?, ?, ?)');
    let n = 0;
    const push = (job: string, kind: string, payload: object) => {
      const id = `x${++n}`;
      action.run(id, 's', 'coding.push_pr', JSON.stringify({ branch: `coding/${job}` }), '{}', '2030-01-08T09:00:00Z');
      event.run('s', id, kind, JSON.stringify(payload), '2030-01-08T09:00:00Z');
    };
    push('f-001-t01-0a1b2c3d', 'action.failed', { error: 'GitHub did not answer.\nMore words' });
    push('f-001-t02-0a1b2c3d', 'action.failed', { error: 'GitHub did not answer.' });
    push('f-001-t02-0a1b2c3d', 'action.done', {});
    const job = (step: string, jobId: string) => ({ step, jobId, state: 'ended' }) as unknown as QueueJob;
    const b = settled([[A, { state: 'done', pr: 7 }]]);
    b.steps = [A, B, C].map((step) => ({ step, state: 'done', pr: null, note: null })) as unknown as typeof b.steps;
    const jobs = [job(A, 'f-001-t01-0a1b2c3d'), job(B, 'f-001-t02-0a1b2c3d')];
    const text = closeBatch(b, [], new Map(), jobs, db).report;
    const part = (h: string) => text.split(`## ${h}\n`)[1]!.split('\n\n')[0]!;
    assert.equal(
      part('Waiting on the owner'),
      `- ${A} · done, but its PR did not open: GitHub did not answer. Its work is on coding/f-001-t01-0a1b2c3d: Open PR on its job (Coding page) tries again.`,
    );
    assert.equal(part('Landed'), '- none', 'nothing without a PR reads as landed');
    assert.equal(part('Done, no PR named'), `- ${B}\n- ${C}`);
  });

  it('a skip that names no owner action is Failed', () => {
    const b = settled([[A, { state: 'skipped', note: 'the checks failed' }]]);
    assert.match(report(b, new Map()), /## Failed\n- alpha:F-001-T01 · skipped: the checks failed/);
  });

  it('lists an open owner question of a batch step under Waiting on the owner', () => {
    const asks: StepEvidence = {
      ...inReview,
      task: { acceptance: ['It works.', 'Owner question: may it ship without a card?'] },
    };
    const b = settled([[A, { state: 'done', pr: 7 }]]);
    const text = report(b, new Map([[A, asks]]));
    assert.match(
      text,
      /## Waiting on the owner\n- alpha:F-001-T01 · #7 · open owner question: may it ship without a card\?/,
    );
  });

  // Review of #2027: an answer hides only the question it follows; every open question is listed, worded "Owner
  // question", "Owner decides", "Owner decision" or marked 🧑, and an ownerKind decision with no question line.
  const waitingOn = (acceptance: string[], ownerKind?: string) => {
    const b = settled([[A, { state: 'done', pr: 7 }]]);
    const text = report(b, new Map([[A, { ...inReview, task: { acceptance, ownerKind } }]]));
    return text.slice(text.indexOf('## Waiting on the owner'), text.indexOf('## Next batch'));
  };

  it('an answer hides only the question it answers', () => {
    const text = waitingOn([
      'Owner question: which runner?',
      'Owner 2026-12-01: the local one.',
      'Owner question, in plain words: may it ship without a card?',
    ]);
    assert.doesNotMatch(text, /which runner/);
    assert.match(text, /open owner question: may it ship without a card\?/);
  });

  it('lists every open question, however the record words it', () => {
    const text = waitingOn(['Owner decides: the colour.', '🧑 the owner picks a name.', 'It works.']);
    assert.match(text, /open owner question: the colour\./);
    assert.match(text, /open owner question: 🧑 the owner picks a name\./);
  });

  it('names an owner decision step with no question line and no answer', () => {
    assert.match(waitingOn(['It works.'], 'decision'), /open owner decision \(no answer recorded\)/);
    assert.doesNotMatch(waitingOn(['Owner 2026-12-01: yes.'], 'decision'), /open owner/);
  });

  it('stays under the store limit however long the batch, so the batch still closes', async () => {
    const steps = Array.from({ length: 10 }, (_, i) => `alpha:F-0${String(10 + i)}-T01`);
    const long = 'x'.repeat(600);
    const w = world(
      new Map(
        steps.map((s) => [
          s,
          { ...inReview, task: { acceptance: Array.from({ length: 5 }, () => `Owner question: ${long}`) } },
        ]),
      ),
    );
    w.q.freeze(1, steps, new Date('2030-01-08T09:00:00Z'));
    for (const s of steps)
      w.q.progress(1, s, { state: 'skipped', note: `owner decision: ${long.slice(0, 400)}` }, w.clock);
    await w.supervisor.tick();
    const text = w.q.closing(1, 1)!.report!;
    assert.ok(text.length <= 8000);
    assert.match(text, /more not shown/);
    assert.match(text, /## Next batch\nbatch 2 frozen/, 'the freeze outcome is kept whole');
    assert.equal(w.q.current(1)!.batch, 2, 'the next batch froze');
  });
});
