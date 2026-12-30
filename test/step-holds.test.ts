// B-516-T08: a finished job's step is held from the end of its job until its card, its branch or the owner ends the
// hold (docs/design/B-516-T08.md). The real store, coding jobs, repository and queue supervisor over one database; only
// the agent and the PR opener are fakes. Invented data.
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { describe, it } from 'node:test';
import { EvaJobs } from '../src/eva-jobs.ts';
import { PR_WORKER_MS } from '../src/executors.ts';
import type { StartStepReply } from '../src/queue-start.ts';
import { readBranchPr } from '../src/step-taken.ts';
import { Store } from '../src/store.ts';
import {
  commit,
  ends,
  git,
  MINUTE,
  NEXT,
  passed,
  STEP,
  world,
  type WorldOptions,
} from './fixtures/step-holds-world.ts';

describe('B-516-T08 what holds a finished step', () => {
  it('an approved card whose push still runs', async () => {
    const w = await world();
    await w.job();
    await w.open();
    await w.pass();
    let during: StartStepReply | undefined;
    w.store.codingPrOpener = () => {
      during = w.start();
      return 'https://github.com/invented/alpha/pull/7';
    };
    assert.equal(w.store.decide(w.cards()[0]!.id, 'approve', 'owner').error, undefined);
    assert.deepEqual(during, { state: 'held' });
    const after = await w.pass();
    assert.deepEqual(after.started, []);
    assert.match(after.wait, /F-001-T01.*PR #7/);
    assert.deepEqual(after.causes, ['in-pr']);
  });

  it('a push that failed, and the River says so (en, it); the queue goes on with its next step', async () => {
    const refuse = () => {
      throw new Error('invented: /private/place does not answer');
    };
    for (const [language, words] of [
      ['en', /F-001-T01 is done.*its PR did not open/],
      ['it', /F-001-T01 è fatto.*la sua PR non si è aperta/],
    ] as const) {
      const w = await world({ language });
      await w.job();
      await w.open();
      w.store.codingPrOpener = refuse;
      w.store.decide(w.cards()[0]!.id, 'approve', 'owner');
      const after = await w.pass();
      assert.deepEqual(after.started, []);
      assert.match(after.wait, words);
      assert.doesNotMatch(after.wait, /private/);
      assert.deepEqual(after.causes, ['pr-failed']);
    }
    const two = await world({ steps: [STEP, NEXT] });
    await two.job();
    await two.open();
    two.store.codingPrOpener = refuse;
    two.store.decide(two.cards()[0]!.id, 'approve', 'owner');
    assert.deepEqual((await two.pass()).started, [NEXT]);
  });

  it('without the new button: Open PR again makes a card, and rejecting it lets the step go', async () => {
    const w = await world();
    await w.job();
    await w.open();
    w.store.codingPrOpener = () => {
      throw new Error('invented');
    };
    w.store.decide(w.cards()[0]!.id, 'approve', 'owner');
    const again = w.openPrAgain();
    const waits = await w.pass();
    assert.deepEqual([waits.started, waits.causes], [[], ['card']]);
    w.store.decide(again, 'reject', 'owner');
    assert.deepEqual((await w.pass()).started, [STEP]);
  });

  it('a push NERV stopped in the middle counts as failed after a while, never as running for ever', async () => {
    const w = await world();
    await w.job();
    await w.open();
    // The card is approved and its single use spent, and no result was ever written.
    const { id } = w.cards()[0]!;
    const { grantId } = w.store.ledger.decide(id, 'approve', 'owner');
    w.store.db.prepare('UPDATE grants SET used = ? WHERE id = ?').run(new Date().toISOString(), grantId!);
    const early = await w.pass();
    assert.deepEqual([early.started, early.causes], [[], ['in-pr']]);
    assert.deepEqual((await w.pass(PR_WORKER_MS + MINUTE)).causes, ['pr-failed']);
  });
});

describe('B-516-T08 how a hold ends', () => {
  it('a rejected card, and a card that expires', async () => {
    const rejected = await world();
    await rejected.job();
    await rejected.open();
    assert.deepEqual((await rejected.pass()).causes, ['card']);
    rejected.store.decide(rejected.cards()[0]!.id, 'reject', 'owner');
    assert.deepEqual((await rejected.pass()).started, [STEP]);

    const expired = await world();
    await expired.job();
    await expired.open();
    expired.store.db
      .prepare('UPDATE approvals SET expires = ? WHERE id = ?')
      .run(new Date(Date.now() - 1000).toISOString(), expired.cards()[0]!.id);
    assert.deepEqual((await expired.pass()).started, [STEP]);
  });

  it('a job with no commit to open, and one whose newest commit is only its unfinished work', async () => {
    for (const does of [() => passed, (w: string) => (commit(w, 'WIP: invented'), passed)]) {
      const w = await world();
      await w.job(does);
      await w.open();
      assert.equal(w.cards().length, 0);
      assert.deepEqual((await w.pass()).started, [STEP]);
    }
  });

  it('the branch of a job whose push failed is gone: the hold ends, and the owner is told once', async () => {
    const w = await world();
    const jobId = await w.job();
    await w.open();
    w.store.codingPrOpener = () => {
      throw new Error('invented');
    };
    w.store.decide(w.cards()[0]!.id, 'approve', 'owner');
    git(w.repo, 'worktree', 'remove', '--force', join(w.home, 'repos', 'alpha.worktrees', `job-${jobId}`));
    git(w.repo, 'branch', '-qD', `coding/${jobId}`);
    await w.pass(11 * MINUTE);
    assert.deepEqual((await w.pass(11 * MINUTE)).started, [STEP]);
    const lines = w.store.inboxPage(0, 20).items.filter((i) => /branch .*is gone/.test(i.message));
    assert.equal(lines.length, 1);
  });

  it('a Git that does not answer ends nothing', { skip: process.platform === 'win32' }, async () => {
    const w = await world();
    const restore = w.noCard();
    await w.job();
    restore();
    await w.open();
    const bin = join(w.home, 'bin');
    mkdirSync(bin);
    writeFileSync(join(bin, 'git'), '#!/bin/sh\nexit 128\n');
    chmodSync(join(bin, 'git'), 0o755);
    const path = process.env.PATH;
    process.env.PATH = bin + delimiter + path;
    try {
      const blind = await w.pass(2 * MINUTE);
      assert.deepEqual([blind.started, blind.causes], [[], ['job-ending']]);
    } finally {
      process.env.PATH = path;
    }
    await w.pass(2 * MINUTE);
    assert.equal(w.cards().length, 1, 'once Git answers, the card is made');
  });
});

describe('B-516-T08 a job that ended without its card', () => {
  it('gets it from the next pass: the step does not start, and the work is not lost', async () => {
    const w = await world();
    const restore = w.noCard();
    const jobId = await w.job();
    restore();
    await w.open();
    const early = await w.pass();
    assert.deepEqual(early.started, []);
    const repaired = await w.pass(2 * MINUTE);
    assert.deepEqual([repaired.started, repaired.causes], [[], ['card']]);
    assert.equal(w.cards().length, 1);
    assert.equal((JSON.parse(w.cards()[0]!.args) as { branch: string }).branch, `coding/${jobId}`);
  });

  it('is found also when no queue has the step', async () => {
    const w = await world({ steps: [NEXT] });
    const restore = w.noCard();
    await w.job();
    restore();
    await w.pass(2 * MINUTE);
    assert.equal(w.cards().length, 1);
  });
});

describe('B-516-T08 an uncertain job the owner reconciled', () => {
  /** A job on F-001-T01 whose NERV stopped, with `does` done in its worktree; the owner then confirms it. */
  const interrupted = async (does: (worktree: string) => void) => {
    const w = await world();
    const jobId = 'f-001-t01-742ada24';
    const worktree = join(w.home, 'repos', 'alpha.worktrees', `job-${jobId}`);
    git(w.repo, 'worktree', 'add', '-q', '-b', `coding/${jobId}`, worktree, 'main');
    does(worktree);
    const jobs = new EvaJobs(w.store.db);
    jobs.begin({ id: `coding-${jobId}`, sortieId: w.ownerSortie, key: 'coding:alpha', hash: 'h' });
    jobs.recover(w.store.ledger, new Date(), () => false);
    await w.open();
    assert.deepEqual((await w.pass()).causes, ['repo-held']);
    jobs.reconcile(w.store.ledger, `coding-${jobId}`, 'the work is committed on its branch');
    return w;
  };

  it('with a commit on its branch: the owner is asked, and the step does not start again', async () => {
    const w = await interrupted((worktree) => commit(worktree));
    assert.deepEqual((await w.pass()).started, []);
    const asked = await w.pass(2 * MINUTE);
    assert.deepEqual([asked.started, asked.causes], [[], ['card']]);
    assert.match(w.cards()[0]!.args, /interrupted/, 'the card says that the job did not end by itself');
  });

  it('with no commit: the step is free again', async () => {
    const w = await interrupted(() => {});
    await w.pass();
    assert.deepEqual((await w.pass(2 * MINUTE)).started, [STEP]);
  });
});

describe('B-516-T08 what holds nothing', () => {
  it('a job that failed, one whose agent reports a problem, and one that asked for a package', async () => {
    const request = 'NERV-PACKAGE-REQUEST {"name":"invented-package","version":"1.0.0","why":"invented"}';
    for (const does of [
      () => {
        throw new Error('invented failure');
      },
      (w: string) => (commit(w), { ...passed, testPassed: false }),
      (w: string) => (commit(w), { ...passed, testSummary: request }),
    ]) {
      const w = await world();
      await w.job(does);
      await w.open();
      assert.deepEqual((await w.pass()).started, [STEP]);
    }
  });

  it('a job whose receipt recovery had settled before its end', () => {
    const home = mkdtempSync(join(tmpdir(), 'nerv-step-holds-'));
    const store = new Store(join(home, 'nerv.db'), undefined, { home });
    ends.push(() => {
      store.close();
      rmSync(home, { recursive: true, force: true });
    });
    const jobs = new EvaJobs(store.db);
    const sortieId = store.ledger.openSortie('owner', 'Invented', 'trusted');
    const hold = { jobId: 'f-001-t01-742ada24', step: STEP };
    jobs.begin({ id: 'coding-1', sortieId, key: 'coding:alpha', hash: 'h' });
    jobs.recover(store.ledger, new Date(), () => false);
    const rows = () => store.db.prepare('SELECT count(*) AS n FROM step_holds').get() as { n: number };
    assert.equal(jobs.finish('coding-1', 'completed', 'invented', new Date(), hold), false);
    assert.equal(rows().n, 0);
    jobs.begin({ id: 'coding-2', sortieId, key: 'coding:beta', hash: 'h' });
    assert.equal(jobs.finish('coding-2', 'completed', 'invented', new Date(), hold), true);
    assert.equal(rows().n, 1);
  });
});

describe('B-516-T08 GitHub ends a hold', () => {
  /** F-001-T01 done by a job whose push opened PR 7, or failed. */
  const pushed = async (deps: WorldOptions, opens = true) => {
    const w = await world(deps);
    await w.job();
    await w.open();
    w.store.codingPrOpener = () => {
      if (!opens) throw new Error('invented');
      return 'https://github.com/invented/alpha/pull/7';
    };
    w.store.decide(w.cards()[0]!.id, 'approve', 'owner');
    return w;
  };
  const why = (w: { store: Store }) =>
    (w.store.db.prepare('SELECT why FROM step_holds').get() as { why: string | null }).why;
  const listed = (ref: string) => async () => ({
    prs: [{ repo: 'alpha', ref, text: 'F-001-T01: invented' }],
    claims: new Map(),
  });

  it('its PR is seen, open or merged: from then on GitHub holds the step', async () => {
    for (const state of ['open', 'merged'] as const) {
      const asked: string[] = [];
      const w = await pushed({
        branchPr: async (repo, branch) => (asked.push(`${repo} ${branch}`), { number: 7, state }),
        taken: listed('PR #7'),
      });
      const after = await w.pass();
      assert.equal(why(w), 'pr');
      assert.deepEqual([after.started, after.causes], [[], ['in-pr']], 'the PR itself holds the step now');
      assert.match(asked[0]!, /^alpha coding\/f-001-t01-[0-9a-f]{8}$/);
    }
  });

  it('its PR was closed without merge: the step can start again', async () => {
    const w = await pushed({ branchPr: async () => ({ number: 7, state: 'closed' }) });
    assert.deepEqual((await w.pass()).started, [STEP]);
    assert.equal(why(w), 'pr-closed');
  });

  it('no PR is listed yet, or the read fails: it ends nothing', async () => {
    for (const branchPr of [
      async () => null,
      async () => {
        throw new Error('invented: GitHub does not answer');
      },
    ]) {
      const w = await pushed({ branchPr });
      const after = await w.pass();
      assert.deepEqual([after.started, after.causes], [[], ['in-pr']]);
      assert.equal(why(w), null);
    }
  });

  it('a push that failed because another PR has the step: that PR holds it', async () => {
    const w = await pushed({ branchPr: async () => null, taken: listed('PR #9') }, false);
    const after = await w.pass();
    assert.equal(why(w), 'pr');
    assert.deepEqual(after.started, []);
    assert.match(after.wait, /PR #9/);
  });

  it('a push reported as failed whose PR is there all the same', async () => {
    const w = await pushed({ branchPr: async () => ({ number: 7, state: 'open' }), taken: listed('PR #7') }, false);
    await w.pass();
    assert.equal(why(w), 'pr');
  });

  it('gh is asked for the branch in any state, and an empty list is no PR', async () => {
    const asked: string[][] = [];
    const answer = (text: string) => async (args: string[]) => (asked.push(args), text);
    const found = await readBranchPr('alpha', 'coding/x', answer('[{"number":7,"state":"MERGED"}]'));
    assert.deepEqual(found, { number: 7, state: 'merged' });
    assert.equal(await readBranchPr('alpha', 'coding/x', answer('[]')), null);
    assert.ok(asked[0]!.includes('all') && asked[0]!.includes('coding/x') && asked[0]!.includes('voidbrain/alpha'));
  });
});
