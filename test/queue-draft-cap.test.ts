// F-185-T41: the open-PR limit counts only ready PRs; open drafts have their own cap of 10. Invented repositories only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { prWaitText } from '../src/queue-page-words.ts';
import { DRAFT_PR_CAP, nextInQueue, prWait } from '../src/queues.ts';
import { QueueStore, batchPrWait, queueBatchText } from '../src/queue-store.ts';
import { countOpenPrs } from '../src/open-prs.ts';
import type { WorkGraphNode } from '../src/live-index.ts';

const node = (id: string, repo: string): WorkGraphNode =>
  ({
    id: `${repo}:${id}`,
    repo,
    kind: 'step',
    state: 'available',
    dependsOn: [],
    category: 'code',
    placement: 1,
  }) as unknown as WorkGraphNode;

const next = (open: number, drafts: number) =>
  nextInQueue(1, [node('A1', 'alpha')], {
    batches: new Map([[1, ['alpha:A1']]]),
    openPrs: new Map([['alpha', { open, drafts }]]),
    prLimit: 20,
  });

test('F-185-T41: the draft cap is 10', () => {
  assert.equal(DRAFT_PR_CAP, 10);
});

test('F-185-T41: many drafts below the cap do not stop a queue; ready PRs over the limit do', () => {
  assert.equal(next(19, 9).step, 'alpha:A1');
  assert.equal(next(19, 9).prWait, undefined);
  assert.deepEqual(next(21, 0).prWait, { repo: 'alpha', open: 21, limit: 20 });
  assert.equal(next(21, 0).step, null);
});

test('F-185-T41: 10 drafts wait on the draft cap, even with few ready PRs', () => {
  const held = next(5, 10);
  assert.equal(held.step, null);
  assert.deepEqual(held.prWait, { repo: 'alpha', open: 5, limit: 20, drafts: 10, draftCap: 10 });
  assert.equal(next(5, 9).step, 'alpha:A1');
});

test('F-185-T41: a count that cannot be read still waits', () => {
  assert.equal(prWait('alpha', { open: null, why: 'gh failed' }, 20)?.open, null);
});

test('F-185-T41: the count splits ready PRs from drafts', () => {
  const list = [{ isDraft: false }, { isDraft: true }, { isDraft: true }, {}].map((p, i) => ({ number: i + 1, ...p }));
  const calls: string[][] = [];
  const got = countOpenPrs('alpha', (a) => (calls.push(a), JSON.stringify(list)));
  assert.deepEqual(got, { open: 2, drafts: 2 });
  assert.match(calls[0]!.join(' '), /number,isDraft/);
});

test('F-185-T41: each wait says which cap holds, in the queue text and the page words', () => {
  const q = new QueueStore(new DatabaseSync(':memory:'));
  const b = q.freeze(1, ['alpha:F-001-T01'], new Date('2030-01-07T09:00:00Z'));
  assert.match(
    queueBatchText(
      b,
      1,
      batchPrWait(b, () => ({ open: 21 }), 20),
    ),
    /alpha has 21 ready PRs \(limit 20\)/,
  );
  assert.match(
    queueBatchText(
      b,
      1,
      batchPrWait(b, () => ({ open: 5, drafts: 10 }), 20),
    ),
    /alpha has 10 draft PRs \(cap 10\): fix or close some/,
  );
  const words = {
    rvPrWait: 'ready {repo} {n} {limit}',
    rvPrWaitUnknown: 'unknown {repo} {why}',
    rvPrWaitDrafts: 'drafts {repo} {n} {limit}',
    rvPrOver: '',
    rvPrOverAll: '',
    rvPrWaitAll: '',
    rvPrOverUnknown: '',
    rvPrOverDrafts: '',
  };
  assert.equal(
    prWaitText({ repo: 'a', open: 5, limit: 20, drafts: 10, draftCap: 10 }, 'Alpha', words),
    'drafts Alpha 10 10',
  );
  assert.equal(prWaitText({ repo: 'a', open: 21, limit: 20 }, 'Alpha', words), 'ready Alpha 21 20');
});
