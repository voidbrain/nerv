// F-166-T17 (owner 2026-12-05: "Gap review all project together?", "maybe a accept button?"): Accept drafts the
// missing record as a PR in the owning project through solution.new_record_pr behind the Orange card, and the row then
// shows the PR; Decline hides the proposal while its evidence is unchanged. Unit tests for the key, the checks and the
// store, and the join across HTTP, the gate, git and the Gap review route. Neutral invented data.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { applyGapDecisions, GapDecisionStore, parseGapDecline } from '../src/gap-decisions.ts';
import { draftRecord, parseNewRecordRequest } from '../src/new-record.ts';
import { gapKey, readGapAnswer } from '../src/workshop-gaps.ts';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';
import type { OwnerAction } from '../src/runtime-api.ts';
import { makeFakeSolution, writeSolutionHome } from './fixtures/solution-order.ts';

const GAPS = [
  {
    kind: 'missing-estimate',
    where: 'beta:F-010-T01',
    evidence: 'beta:F-010-T01 has no effort',
    proposal: 'alpha: add a closed day per step',
  },
  { kind: 'missing-check', where: 'beta:F-011', evidence: 'no Check line', proposal: 'beta: write the Check' },
];

describe('F-166-T17 the key and the checks', () => {
  it('gives each proposal a key from its kind, where and evidence', () => {
    const [a, b] = readGapAnswer({ version: 1, gaps: GAPS, notServed: [] }).gaps;
    assert.match(a!.key, /^[0-9a-f]{16}$/);
    assert.notEqual(a!.key, b!.key);
    assert.equal(a!.key, gapKey(GAPS[0]!), 'the same evidence keeps its key');
    assert.notEqual(gapKey({ ...GAPS[0]!, evidence: 'beta:F-010-T01 has no effort yet' }), a!.key);
    assert.equal(gapKey({ ...GAPS[0]!, proposal: 'reworded' } as (typeof GAPS)[0]), a!.key, 'not the proposal words');
  });

  it('takes a decline with an optional reason, and refuses anything else', () => {
    const key = gapKey(GAPS[0]!);
    assert.deepEqual(parseGapDecline({ key }), { key, reason: '' });
    assert.deepEqual(parseGapDecline({ key, reason: '  not ours  ' }), { key, reason: 'not ours' });
    for (const bad of [null, [], {}, { key: 'x' }, { key, reason: 'a'.repeat(501) }, { key, reason: 3 }, { key, x: 1 }])
      assert.throws(() => parseGapDecline(bad), Error, JSON.stringify(bad));
  });

  it('takes an accepted proposal into a new record request, and its evidence into the record', () => {
    const key = gapKey(GAPS[0]!);
    assert.deepEqual(
      parseNewRecordRequest({ repo: 'alpha', title: 'Add a closed day', gap: { key, evidence: ' no  effort ' } }),
      { repo: 'alpha', title: 'Add a closed day', gap: { key, evidence: 'no effort' } },
    );
    for (const gap of [null, { key }, { key: 'x', evidence: 'e' }, { key, evidence: '' }, { key, evidence: 'e', x: 1 }])
      assert.throws(() => parseNewRecordRequest({ repo: 'alpha', title: 'Add a closed day', gap }), Error);
    const { record } = draftRecord('F-008', 'Add a closed day', '2026-12-05', 'beta | F-010-T01 has no effort');
    assert.match(
      record,
      /\| \*\*Issue\*\* \| Owner 2026-12-05 accepted a NERV Gap review proposal: "Add a closed day"\. Evidence: beta \/ F-010-T01/,
    );
  });

  it('keeps decisions: a declined proposal is gone, an accepted one shows its PR', () => {
    const db = new DatabaseSync(':memory:');
    const store = new GapDecisionStore(db);
    const [a, b] = readGapAnswer({ version: 1, gaps: GAPS, notServed: ['gamma'] }).gaps;
    store.decline({ key: a!.key, reason: 'not ours' });
    store.accepted(b!.key, 'https://github.com/example/beta/pull/4');
    assert.throws(() => store.accepted(b!.key, 'not a link'), Error);
    const view = applyGapDecisions({ state: 'ready', gaps: [a!, b!], notServed: ['gamma'] }, store.list());
    assert.deepEqual(view, {
      state: 'ready',
      gaps: [{ ...b!, pr: 'https://github.com/example/beta/pull/4' }],
      notServed: ['gamma'],
    });
    assert.deepEqual(applyGapDecisions({ state: 'failed', reason: 'down' }, store.list()), {
      state: 'failed',
      reason: 'down',
    });
    db.close();
  });
});

describe('F-166-T17 the join: Gap review -> Decline, Accept -> Orange gate -> one PR, shown on the row', () => {
  const roots: string[] = [];
  after(() => {
    while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true });
  });

  it('hides a declined proposal and shows the PR of an accepted one', async () => {
    const fake = makeFakeSolution();
    roots.push(fake.root);
    const git = (...args: string[]) => execFileSync('git', ['-C', fake.alpha.dir, ...args], { encoding: 'utf8' });
    mkdirSync(join(fake.alpha.dir, 'docs/work/records'), { recursive: true });
    writeFileSync(join(fake.alpha.dir, '.harness.json'), JSON.stringify({ workItems: { enabled: true } }) + '\n');
    writeFileSync(join(fake.alpha.dir, 'docs/work/records/F-001.md'), '### F-001\n\n**Paint the fence**\n');
    git('add', '.');
    git('commit', '-qm', 'records');
    git('push', '-q', 'origin', 'main');

    const home = writeSolutionHome(fake.root, fake.coordinator.dir);
    const store = new Store(':memory:', undefined, { home });
    store.codingPrOpener = () => 'https://github.com/example/alpha/pull/9';
    Object.assign(store, {
      liveIndexGaps: async () => ({ state: 'ready', ...readGapAnswer({ version: 1, gaps: GAPS, notServed: [] }) }),
      act: (action: OwnerAction) => {
        const sortieId = store.ledger.openSortie('owner', action.request.slice(0, 500), 'trusted');
        return store.runAction(sortieId, { tool: action.tool, args: action.args, stage: action.stage ?? 'production' });
      },
    });
    const token = 'g'.repeat(32);
    const server = makeServer(store, token, { language: 'en', timeZone: 'Europe/Rome' });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', () => done()));
    const origin = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`;
    const call = async (method: string, path: string, body?: unknown) => {
      const res = await fetch(origin + path, {
        method,
        headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      return { status: res.status, data: (await res.json()) as Record<string, unknown> };
    };
    const gaps = async () => (await call('GET', '/api/live-index/gaps')).data.gaps as { key: string; pr?: string }[];
    try {
      const [first, second] = await gaps();
      assert.ok(first && second);

      // Decline: gone, and it stays gone; a bad decline is refused.
      assert.equal((await call('PUT', '/api/live-index/gap-decisions', { key: 'nope' })).status, 400);
      await call('PUT', '/api/live-index/gap-decisions', { key: second.key, reason: 'not ours' });
      assert.deepEqual(
        (await gaps()).map((g) => g.key),
        [first.key],
      );

      // Accept: nothing is pushed before the owner approves; then one PR to the owner, and the row shows it.
      const act = await call('POST', '/api/actions', {
        request: 'docs(F-002): new record from the NERV Workshop: add a closed day per step',
        tool: 'solution.new_record_pr',
        args: {
          repo: 'alpha',
          title: 'add a closed day per step',
          gap: { key: first.key, evidence: GAPS[0]!.evidence },
        },
        stage: 'production',
      });
      assert.deepEqual([act.data.outcome, act.data.pattern], ['approval', 'orange']);
      assert.equal((await gaps())[0]!.pr, undefined);
      const result = (await call('POST', `/api/approvals/${String(act.data.approvalId)}`, { decision: 'approve' })).data
        .result as { prUrl: string; branch: string };
      assert.equal(result.prUrl, 'https://github.com/example/alpha/pull/9');
      assert.deepEqual(await gaps(), [{ ...first, pr: 'https://github.com/example/alpha/pull/9' }]);
      const record = execFileSync(
        'git',
        ['-C', fake.alpha.remote, 'show', `${result.branch}:docs/work/records/F-002.md`],
        {
          encoding: 'utf8',
        },
      );
      assert.match(record, /accepted a NERV Gap review proposal/);
    } finally {
      await new Promise<void>((done) => {
        server.close(() => done());
        server.closeAllConnections();
      });
      store.close();
    }
  });
});
