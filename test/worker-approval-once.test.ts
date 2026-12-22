// B-552: the owner approves another base's card, the action takes effect, and its result cannot be recorded. The
// approval used to roll back with the result, so the card was open again and a second Approve ran the action twice.
// Invented data only; git works on a repository and a bare remote in a temporary folder, and no PR is opened anywhere.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { runCodingJobInWorktree } from '../src/coding-job.ts';
import { remoteOutcomeText, withRemoteResults } from '../src/runtime-api.ts';
import { ActionOutcomeUnknown } from '../src/runtime-approvals.ts';
import { RuntimePeers } from '../src/runtime-peers.ts';
import { REFUSED_BEFORE_GATE, RpcFault } from '../src/rpc.ts';
import { OWNER_SOURCE, settledOutcome, Store } from '../src/store.ts';
import { removeDir, scope } from './fixtures/teardown.ts';

for (const key of Object.keys(process.env)) if (key.startsWith('GIT_')) delete process.env[key];

/** A store with one worker job claimed by NERV-01, and what a test needs to follow it. */
function base(root: string) {
  const home = join(root, 'home');
  mkdirSync(home);
  const open = () => {
    const store = new Store(join(home, 'nerv.sqlite'), undefined, { home });
    // The authority check reads enrolled bases from the Kaji registry; these tests are about the action, not enrollment.
    (
      store as unknown as { sortiesController: { assertWorkerAuthority: () => void } }
    ).sortiesController.assertWorkerAuthority = () => {};
    return store;
  };
  const store = open();
  const session = randomUUID();
  const { epoch } = store.workerJobs.open('NERV-01', session);
  const item = { id: randomUUID(), request: 'do it', tool: 'coding.push_pr', args: {} };
  const context = { session, epoch, expires: Date.now() + 60_000 };
  const { lease } = store.workerJobs.claim('NERV-01', item, context) as {
    lease: Parameters<Store['workerJobs']['finish']>[0];
  };
  return {
    store,
    lease,
    sortie: () => store.ledger.openSortie(OWNER_SOURCE, 'Do it', 'trusted'),
    kinds: (sortie: string) => store.events(sortie).map((e) => e.kind),
    receipt: () => {
      const job = store.db.prepare('SELECT state,result FROM worker_jobs WHERE id=?').get(lease.id) as {
        state: string;
        result: string;
      };
      return { state: job.state, ...(JSON.parse(job.result) as { outcome?: string; error?: string }) };
    },
    /** What NERV-01 gets when it sends the same request again. */
    resend: (to = store) => to.workerJobs.claim('NERV-01', item, context),
    /** NERV stops and starts again. */
    restart: () => (store.close(), open()),
    /** The next write of the result fails once, as on a full disk. */
    breakLedger: () => {
      const finished = store.ledger.finished.bind(store.ledger);
      store.ledger.finished = (() => {
        store.ledger.finished = finished;
        throw new Error('disk I/O error');
      }) as typeof finished;
    },
  };
}

/** A card for coding.push_pr bound to the worker job, and the PRs its approval opened. */
async function pushCard() {
  const own = scope('worker-approval-once');
  const root = own.add(mkdtempSync(join(tmpdir(), 'nerv-b552-')), removeDir);
  const repo = join(root, 'sample');
  const remote = join(root, 'remote.git');
  const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8', stdio: 'pipe' }).trim();
  git('init', '-q', '--bare', '-b', 'main', remote);
  git('init', '-q', '-b', 'main', repo);
  git('-C', repo, 'config', 'user.email', 'test@example.invalid');
  git('-C', repo, 'config', 'user.name', 'Test');
  writeFileSync(join(repo, 'index.ts'), 'export const value = 1;\n');
  git('-C', repo, 'add', '.');
  git('-C', repo, 'commit', '-qm', 'init');
  git('-C', repo, 'remote', 'add', 'origin', remote);
  git('-C', repo, 'push', '-q', 'origin', 'main');
  const job = await runCodingJobInWorktree(
    { repoId: 'sample', jobId: 'once', prompt: 'Bump the value' },
    [{ id: 'sample', localPath: repo, defaultBranch: 'main' }],
    async (worktree) => {
      writeFileSync(join(worktree, 'index.ts'), 'export const value = 2;\n');
      git('-C', worktree, 'commit', '-qam', 'bump');
      return { testPassed: true, testSummary: '1/1 passed', tokens: 1, costUsd: 0 };
    },
  );
  const b = base(root);
  own.add(b.store, (s) => s.close());
  const opened: string[] = [];
  b.store.codingPrOpener = ({ branch }) => {
    opened.push(branch);
    return `https://example.invalid/org/sample/pull/${opened.length}`;
  };
  const sortie = b.sortie();
  const card = b.store.runAction(sortie, {
    tool: 'coding.push_pr',
    stage: 'production',
    args: {
      worktreePath: job.worktreePath,
      branch: job.branch,
      baseBranch: 'main',
      title: 'Bump the value',
      diffSummary: job.diffSummary,
      head: git('-C', job.worktreePath, 'rev-parse', 'HEAD'),
    },
  });
  b.store.workerJobs.bindApproval(b.lease, card.approvalId!, card);
  const approve = async () => {
    try {
      return await settledOutcome(b.store.decide(card.approvalId!, 'approve', 'owner'));
    } catch (e) {
      return { decision: 'thrown', error: (e as Error).message };
    }
  };
  return { ...b, sortie, opened, approve, close: () => own.close() };
}

const UNKNOWN = /does not know whether coding\.push_pr took effect.*check before/i;

test('B-552: an approved action whose result the ledger cannot record never runs again, and the owner reads why', async () => {
  const t = await pushCard();
  try {
    t.breakLedger();
    const first = await t.approve();
    assert.equal(t.opened.length, 1);
    const again = await t.approve();
    assert.equal(t.opened.length, 1, 'a second Approve opens no second PR');
    assert.match(first.error ?? '', UNKNOWN);
    assert.deepEqual([first.decision, again.decision], ['approve', 'approve'], 'the approval stands');
    assert.ok(t.kinds(t.sortie).includes('action.failed'), 'the trace says that it failed');
    assert.deepEqual([t.receipt().state, t.receipt().outcome], ['completed', 'uncertain'], 'the other base hears it');
    // F-257-T01: nothing is sent again by itself; the owner's own "send again" is a new card that says it is a repeat.
    const retry = await t.store.retrySortie(t.sortie);
    assert.deepEqual([retry?.outcome, retry?.repeat, t.opened.length], ['approval', true, 1]);
  } finally {
    await t.close();
  }
});

test('B-552: an approved action whose receipt for the other base cannot be written never runs again', async () => {
  const t = await pushCard();
  try {
    const finish = t.store.workerJobs.finish.bind(t.store.workerJobs);
    let tries = 0;
    t.store.workerJobs.finish = (lease, result) => {
      if (++tries === 1) throw new Error('Worker result exceeds its bound.');
      finish(lease, result);
    };
    const first = await t.approve();
    await t.approve();
    assert.equal(t.opened.length, 1, 'a second Approve opens no second PR');
    assert.equal(first.error, undefined, 'here the result is known');
    assert.ok(t.kinds(t.sortie).includes('action.done'));
    assert.deepEqual([t.receipt().state, t.receipt().outcome], ['completed', 'uncertain']);
  } finally {
    await t.close();
  }
});

test('B-552: an executor that answers later says the same when its result cannot be recorded', async () => {
  const own = scope('worker-approval-once');
  const b = base(own.add(mkdtempSync(join(tmpdir(), 'nerv-b552-')), removeDir));
  own.add(b.store, (s) => s.close());
  try {
    let sent = 0;
    Object.assign(b.store, { gmail: { send: async () => ({ id: `sent-${++sent}` }) } });
    const sortie = b.sortie();
    const card = b.store.runAction(sortie, {
      tool: 'gmail.send',
      stage: 'production',
      args: { to: 'someone@example.test', subject: 'Invoice', body: 'Neutral.' },
    });
    b.store.workerJobs.bindApproval(b.lease, card.approvalId!, card);
    b.breakLedger();
    const first = await settledOutcome(b.store.decide(card.approvalId!, 'approve', 'owner'));
    await settledOutcome(b.store.decide(card.approvalId!, 'approve', 'owner'));
    assert.equal(sent, 1);
    assert.match(first.error ?? '', /does not know whether gmail\.send took effect/);
    assert.ok(b.kinds(sortie).includes('action.failed'));
    assert.equal(b.receipt().outcome, 'uncertain');
  } finally {
    await own.close();
  }
});

test('B-552: NERV stops while an approved action runs: the other base hears that nobody knows, not that a card waits', async () => {
  const own = scope('worker-approval-once');
  const b = base(own.add(mkdtempSync(join(tmpdir(), 'nerv-b552-')), removeDir));
  let answer: (v: unknown) => void = () => {};
  let sent = 0;
  Object.assign(b.store, { gmail: { send: () => (sent++, new Promise((done) => (answer = done))) } });
  const card = b.store.runAction(b.sortie(), {
    tool: 'gmail.send',
    stage: 'production',
    args: { to: 'someone@example.test', subject: 'Invoice', body: 'Neutral.' },
  });
  b.store.workerJobs.bindApproval(b.lease, card.approvalId!, card);
  const running = settledOutcome(b.store.decide(card.approvalId!, 'approve', 'owner'));
  b.store.expire();
  assert.equal(b.resend().state, 'waiting', 'it still runs here: the other base goes on asking for its result');
  const again = own.add(b.restart(), (s) => s.close());
  try {
    again.expire();
    const reply = b.resend(again);
    assert.deepEqual([reply.state, (reply.result as { outcome?: string }).outcome], ['uncertain', 'uncertain']);
    await settledOutcome(again.decide(card.approvalId!, 'approve', 'owner'));
    assert.equal(sent, 1, 'nothing sends it again');
  } finally {
    answer({ id: 'sent-1' });
    await running;
    await own.close();
  }
});

test("B-552: another base's action without a card keeps its trace, and a resend runs nothing", async () => {
  const own = scope('worker-approval-once');
  const b = base(own.add(mkdtempSync(join(tmpdir(), 'nerv-b552-')), removeDir));
  own.add(b.store, (s) => s.close());
  try {
    const sortie = b.sortie();
    b.breakLedger();
    const reply = b.store.runAction(
      sortie,
      { tool: 'reminders.add', stage: 'production', args: { title: 'Neutral', due: '2099-01-01T09:00:00Z' } },
      b.lease,
    );
    assert.equal(reply.outcome, 'grant');
    assert.match(reply.error ?? '', /does not know whether reminders\.add took effect/);
    assert.ok(b.kinds(sortie).includes('action.failed'));
    assert.equal(b.resend().state, 'uncertain');
    assert.equal(b.store.db.prepare('SELECT count(*) AS n FROM reminders').get()!.n, 1);
  } finally {
    await own.close();
  }
});

test('B-552: a lease that changed before the approval still rejects the card and runs nothing', async () => {
  const t = await pushCard();
  try {
    t.store.db.prepare('UPDATE worker_jobs SET expires=1 WHERE id=?').run(t.lease.id);
    const first = await t.approve();
    assert.match(first.error ?? '', /nothing ran/);
    await t.approve();
    assert.deepEqual([t.opened.length, t.receipt().outcome], [0, 'reject']);
  } finally {
    await t.close();
  }
});

test("B-552: a base that lost its own gate's answer tells the asking base that nobody knows, never that it failed", async () => {
  for (const [lost, outcome] of [
    [new ActionOutcomeUnknown(-32603, 'No answer.'), 'uncertain'],
    [new RpcFault(-32001, 'nervous actions.act timed out after 5000 ms; outcome may be unknown.'), 'uncertain'],
    // Its own gate answered, but the result was lost (the test above).
    [{ outcome: 'grant', error: 'NERV does not know.', unknown: true }, 'uncertain'],
    [new RpcFault(REFUSED_BEFORE_GATE, 'No such tab.'), 'invalid'],
  ] as const) {
    const receipts: { outcome?: string }[] = [];
    const peers = new RuntimePeers({
      nervous: {
        call: async (method: string, params: { result: { outcome?: string } }) =>
          method === 'worker.claim' ? { state: 'claimed', lease: { id: 'x' } } : void receipts.push(params.result),
      },
      getSelfKey: () => 'key',
      act: () => (lost instanceof Error ? Promise.reject(lost) : Promise.resolve(lost)),
    } as never);
    const context = { session: randomUUID(), epoch: 1, expires: Date.now() + 60_000, ownerKey: 'owner' };
    const item = { id: randomUUID(), request: 'Do it', tool: 'reminders.add', args: {} };
    const reply = (await peers.runFromPeer('NERV-01', item as never, ['reminders.add'], context as never)) as {
      outcome?: string;
    };
    assert.deepEqual([reply.outcome, receipts.map((r) => r.outcome)], [outcome, [outcome]]);
  }
  assert.match(remoteOutcomeText('NERV-02', 'gmail.send', { outcome: 'uncertain' }), /could not confirm/);
  const it = remoteOutcomeText('NERV-02', 'gmail.send', { outcome: 'uncertain' }, {}, 'it');
  assert.match(it, /NERV-02 non può confermare se gmail\.send/);
  // The owner reads where and how to free the base, in both languages.
  for (const text of [it, remoteOutcomeText('NERV-02', 'gmail.send', { outcome: 'uncertain' })])
    assert.match(text, /NERV-02.*nerv workers pending.*nerv workers release ID --confirmed-stopped --reason/);
  assert.match(withRemoteResults('Fatto.', [it], 'it'), /^(?!.*non riuscit)/i);
});
