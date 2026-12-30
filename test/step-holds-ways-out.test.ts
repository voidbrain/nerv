// B-516-T08: what lets a held step go again, and what keeps it held (test/step-holds.test.ts has what holds it).
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { databasePath } from '../src/config.ts';
import { EvaJobs } from '../src/eva-jobs.ts';
import { heldSteps, holdStep } from '../src/step-holds.ts';
import { readBranchPr, TakenUnread, type BranchPr } from '../src/step-taken.ts';
import { Store } from '../src/store.ts';
import { ends, MINUTE, NEXT, STEP, world, type WorldOptions } from './fixtures/step-holds-world.ts';

describe('B-516-T08 a card made later', () => {
  it('is approved by the queue only when the newest run passed', async () => {
    const later = async (newest?: 'failed' | 'completed' | 'cancelled') => {
      const w = await world();
      let opened = 0;
      w.store.codingPrOpener = () => `https://example.invalid/alpha/pull/${++opened}`;
      await w.open();
      const makesCards = w.noCard();
      assert.deepEqual((await w.pass()).started, [STEP]);
      const { jobId } = w.store.codingJobs!.list()[0]!;
      await w.store.codingJobs!.settled(jobId);
      makesCards();
      assert.deepEqual(w.cards(), []);
      if (newest) {
        const jobs = new EvaJobs(w.store.db);
        const id = `coding-${jobId}-r1234`;
        await delay(5);
        jobs.begin({ id, sortieId: w.ownerSortie, key: 'coding:alpha', hash: 'h' });
        jobs.finish(id, newest, 'invented');
      }
      await w.store.checkStepHolds(new Date(Date.now() + 2 * MINUTE));
      const [card] = w.cards();
      return { decision: card!.decision, says: String((JSON.parse(card!.args) as { body: string }).body), opened };
    };
    const passed = await later();
    assert.deepEqual([passed.decision, passed.opened], ['approve', 1], 'the grant is live');
    for (const newest of ['failed', 'completed', 'cancelled'] as const) {
      const card = await later(newest);
      assert.deepEqual([card.decision, card.opened], [null, 0], `${newest}: the owner decides`);
      assert.doesNotMatch(card.says, /The job passed/);
    }
  });
});

describe('B-516-T08 the owner lets a step go', () => {
  it('after a failed push, and with a card that waits, which is rejected with it', async () => {
    const failed = await world();
    await failed.job();
    await failed.open();
    failed.store.codingPrOpener = () => {
      throw new Error('invented');
    };
    failed.store.decide(failed.cards()[0]!.id, 'approve', 'owner');
    assert.match(failed.store.releaseStep(STEP), /F-001-T01/);
    assert.deepEqual((await failed.pass()).started, [STEP]);

    const waits = await world();
    await waits.job();
    await waits.open();
    waits.store.releaseStep(STEP);
    assert.equal(waits.cards()[0]!.decision, 'reject');
    assert.deepEqual((await waits.pass()).started, [STEP]);
  });

  it('not while its PR is being opened, and a step nothing holds is said', async () => {
    const w = await world();
    await w.job();
    let during = '';
    w.store.codingPrOpener = () => {
      try {
        w.store.releaseStep(STEP);
      } catch (e) {
        during = (e as Error).message;
      }
      return 'https://github.com/invented/alpha/pull/7';
    };
    w.store.decide(w.cards()[0]!.id, 'approve', 'owner');
    assert.match(during, /being opened/);
    assert.throws(() => w.store.releaseStep(NEXT), /Nothing holds alpha:F-001-T02/);
  });

  it('not while the job is finishing, nor when its card cannot be rejected', async () => {
    const w = await world();
    const put = w.noCard();
    await w.job();
    assert.throws(() => w.store.releaseStep(STEP), /finishing/);
    put();
    const waits = await world();
    await waits.job();
    waits.store.decide = () => ({ error: 'invented: already decided' }) as ReturnType<Store['decide']>;
    assert.throws(() => waits.store.releaseStep(STEP), /already decided/);
  });

  it('with nerv queue release, on a base that never ran the job', () => {
    const home = mkdtempSync(join(tmpdir(), 'nerv-step-holds-'));
    ends.push(() => rmSync(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));
    writeFileSync(join(home, 'config.json'), JSON.stringify({ port: 4317, language: 'en', timeZone: 'Europe/Rome' }));
    const env = { ...process.env, HOME: home, NERV_HOME: home, NERV_PORT: '9' };
    const cli = (...args: string[]) =>
      execFileSync(process.execPath, ['src/cli.ts', ...args], { env, encoding: 'utf8', stdio: 'pipe' });
    const store = new Store(databasePath(home), undefined, { home });
    store.db
      .prepare('INSERT INTO step_holds(job_id, step, since) VALUES(?, ?, ?)')
      .run('f-001-t01-742ada24', STEP, new Date(Date.now() - 60 * MINUTE).toISOString());
    store.close();
    assert.match(cli('queue', 'release', STEP), /F-001-T01/);
    assert.throws(() => cli('queue', 'release', STEP), /Nothing holds/);
  });
});

describe('B-516-T08 a start brings the rows up to date', () => {
  const start = `
    import { Store } from ${JSON.stringify(new URL('../src/store.ts', import.meta.url).href)};
    const store = new Store(process.argv[1], undefined, { home: process.argv[2] });
    store.recoverQueues();
    store.close();`;

  it('two processes at the first start with the table: one row for the card that waits', async () => {
    const w = await world();
    const jobId = await w.job();
    w.store.db.exec('DROP TABLE step_holds');
    const run = () =>
      promisify(execFile)(process.execPath, ['--input-type=module', '-e', start, join(w.home, 'nerv.db'), w.home]);
    await Promise.all([run(), run()]);
    const rows = w.store.db.prepare('SELECT job_id AS job, step, ended FROM step_holds').all();
    assert.deepEqual(
      rows.map((x) => ({ ...x })),
      [{ job: jobId, step: STEP, ended: null }],
    );
  });

  it('back to the old version and forward: a card decided meanwhile ends its hold, a new one gets a hold', async () => {
    const w = await world();
    await w.job();
    // The old version decides the card and makes another job's, and never reads the table.
    w.store.decide(w.cards()[0]!.id, 'reject', 'owner');
    const args = JSON.parse(w.cards()[0]!.args) as Record<string, unknown>;
    w.store.runAction(w.ownerSortie, {
      tool: 'coding.push_pr',
      stage: 'production',
      args: { ...args, branch: 'coding/f-001-t02-742ada24' },
    });
    w.store.recoverQueues();
    const rows = w.store.db.prepare('SELECT step, why FROM step_holds ORDER BY step').all();
    assert.deepEqual(
      rows.map((x) => ({ ...x })),
      [
        { step: STEP, why: 'rejected' },
        { step: NEXT, why: null },
      ],
    );
  });

  it('an ended row goes after 7 days', async () => {
    const w = await world();
    await w.job();
    w.store.decide(w.cards()[0]!.id, 'reject', 'owner');
    const count = () => (w.store.db.prepare('SELECT count(*) AS n FROM step_holds').get() as { n: number }).n;
    w.store.recoverQueues();
    assert.equal(count(), 1);
    w.store.recoverQueues(new Date(Date.now() + 8 * 24 * 60 * MINUTE));
    assert.equal(count(), 0);
  });
});

describe('B-516-T08 a new run of the same job', () => {
  /** The job's next run ends: its hold is written, and nothing after it. */
  const runAgain = (w: Awaited<ReturnType<typeof world>>, jobId: string) => {
    const jobs = new EvaJobs(w.store.db);
    const id = `coding-${jobId}-c1234`;
    jobs.begin({ id, sortieId: w.ownerSortie, key: 'coding:alpha', hash: 'h' });
    assert.equal(jobs.finish(id, 'completed', 'invented', new Date(), { jobId, step: STEP }), true);
  };
  const row = (w: { store: Store }) => ({
    ...(w.store.db.prepare('SELECT pr, why FROM step_holds WHERE step = ?').get(STEP) as {
      pr: number | null;
      why: string | null;
    }),
  });
  /** PR 5 of the job's first run, as it is when the second run has ended. */
  const twice = async (
    state: BranchPr['state'] | 'unread',
    language: 'en' | 'it' = 'en',
    between?: (w: Awaited<ReturnType<typeof world>>) => Promise<void>,
  ) => {
    const old = new Date(Date.now() - 60 * MINUTE).toISOString();
    const w = await world({
      language,
      branchPr: async () => {
        if (state === 'unread') throw new Error('invented: GitHub does not answer');
        return { number: 5, state, ...(state === 'open' ? {} : { closed: old }) };
      },
      taken: async () => ({
        prs: state === 'open' ? [{ repo: 'alpha', ref: 'PR #5', text: 'F-001-T01: invented' }] : [],
        claims: new Map(),
      }),
    });
    const jobId = await w.job();
    await w.open();
    w.store.codingPrOpener = () => 'https://github.com/invented/alpha/pull/5';
    w.store.decide(w.cards()[0]!.id, 'approve', 'owner');
    assert.equal(row(w).pr, 5);
    await between?.(w);
    await delay(5);
    runAgain(w, jobId);
    return w;
  };

  it('its old PR, closed or merged, does not end the hold of the new work', async () => {
    for (const state of ['closed', 'merged'] as const) {
      const w = await twice(state);
      assert.deepEqual(row(w), { pr: null, why: null }, 'the old PR is not the new work');
      w.store.codingPrOpener = () => {
        throw new Error('invented');
      };
      w.store.decide(w.openPrAgain(), 'approve', 'owner');
      const after = await w.pass();
      assert.deepEqual([after.started, after.causes, row(w).why], [[], ['pr-failed'], null]);
    }
  });

  it('whose only card is the approved one of the run before: held, and the River says that NERV opened no PR for it', async () => {
    const w = await twice('closed');
    const after = await w.pass(2 * MINUTE);
    assert.deepEqual([after.started, after.causes, row(w).why], [[], ['pr-unopened'], null]);
    assert.match(after.wait, /F-001-T01: its job ran again.*NERV opened no PR for that run/);
    w.openPrAgain();
    assert.deepEqual((await w.pass()).causes, ['card']);
  });

  it('its PR is still open: seen on the first pass, also just after another failed push was looked at', async () => {
    const w = await twice('open', 'en', async (first) => {
      const args = JSON.parse(first.cards()[0]!.args) as Record<string, unknown>;
      first.store.codingPrOpener = () => {
        throw new Error('invented');
      };
      const { approvalId } = first.store.runAction(first.ownerSortie, {
        tool: 'coding.push_pr',
        stage: 'production',
        args: { ...args, branch: 'coding/f-001-t02-742ada24' },
      });
      heldSteps(first.store.db);
      first.store.decide(approvalId!, 'approve', 'owner');
      assert.equal(heldSteps(first.store.db).get(NEXT)?.state, 'failed');
      await first.pass();
    });
    const { started, causes } = await w.pass();
    assert.deepEqual([started, causes, row(w).why], [[], ['in-pr'], 'pr']);
  });

  it('while GitHub cannot be read, what the River says is true all the same (en, it)', async () => {
    for (const [language, words] of [
      ['en', /NERV opened no PR for that run/],
      ['it', /F-001-T01: il suo job è ripartito.*NERV non ha aperto una PR/],
    ] as const) {
      const after = await (await twice('unread', language)).pass();
      assert.match(after.wait, words);
      assert.doesNotMatch(after.wait, /did not open|non si è aperta/);
    }
  });

  it('interrupted, and reconciled after the first run’s PR was merged: nothing is said to have failed', async () => {
    const old = new Date(Date.now() - 60 * MINUTE).toISOString();
    const w = await world({ branchPr: async () => ({ number: 5, state: 'merged', closed: old }) });
    const jobId = await w.job();
    await w.open();
    w.store.codingPrOpener = () => 'https://github.com/invented/alpha/pull/5';
    w.store.decide(w.cards()[0]!.id, 'approve', 'owner');
    await delay(5);
    const jobs = new EvaJobs(w.store.db);
    const id = `coding-${jobId}-r1234`;
    jobs.begin({ id, sortieId: w.ownerSortie, key: 'coding:alpha', hash: 'h' });
    jobs.recover(w.store.ledger, new Date(), () => false);
    jobs.reconcile(w.store.ledger, id, 'nothing was left to do');
    const after = await w.pass(2 * MINUTE);
    assert.deepEqual([after.started, after.causes], [[], ['pr-unopened']]);
    assert.match(after.wait, /its job ran again, and NERV opened no PR for that run/);
    assert.doesNotMatch(after.wait, /new work|did not open/);
  });

  it('gh says when a closed PR was closed', async () => {
    const answer = async (args: string[]) =>
      args.at(-1)!.includes('closedAt') ? '[{"number":5,"state":"CLOSED","closedAt":"2026-12-23T03:00:00Z"}]' : '[]';
    const found = await readBranchPr('alpha', 'coding/x', answer);
    assert.deepEqual(found, { number: 5, state: 'closed', closed: '2026-12-23T03:00:00Z' });
  });

  it('that writes its hold while a pass adds a missing row keeps its own time', async () => {
    const w = await world();
    const jobId = await w.job();
    w.store.db.exec('DELETE FROM step_holds');
    const since = new Date(Date.now() + MINUTE);
    const racing = new Proxy(w.store.db, {
      get(db, name) {
        if (name !== 'prepare') return Reflect.get(db, name).bind?.(db);
        return (sql: string) =>
          sql.startsWith('SELECT 1 FROM step_holds')
            ? { get: () => void holdStep(db, { jobId, step: STEP }, since) }
            : db.prepare(sql);
      },
    });
    heldSteps(racing);
    const kept = w.store.db.prepare('SELECT since FROM step_holds').get() as { since: string };
    assert.equal(kept.since, since.toISOString());
  });
});

describe('B-516-T08 the review of the owner command and of a takeover', () => {
  it('a card approved just before the command rejects it: its PR is being opened, so the step stays held', async () => {
    const w = await world();
    await w.job();
    let asked = 0;
    w.store.decide = () => {
      if (++asked > 3) throw new Error('asked again and again');
      return { decision: 'approve' };
    };
    assert.throws(() => w.store.releaseStep(STEP), /still held/);
    assert.equal(heldSteps(w.store.db).get(STEP)?.state, 'card');
  });

  it('work on the base that ran the job is said so (en, it), not that the job is finishing', async () => {
    for (const [language, words] of [
      ['en', /F-001-T01 is done.*on the base that ran/],
      ['it', /F-001-T01 è fatto.*sulla base che ha eseguito/],
    ] as const) {
      const w = await world({ language });
      const put = w.noCard();
      await w.job();
      put();
      await w.open();
      // The new main has the hold, and no receipt of the job.
      w.store.db.exec('DELETE FROM eva_jobs');
      const after = await w.pass(2 * MINUTE);
      assert.deepEqual([after.started, after.causes], [[], ['other-base']]);
      assert.match(after.wait, words);
      assert.match(w.store.releaseStep(STEP, new Date(Date.now() + 2 * MINUTE)), /is free/);
    }
  });
});

describe('B-516-T08 GitHub does not answer', () => {
  /** Three finished steps whose push failed, in one repository. */
  const three = async (deps: WorldOptions) => {
    const w = await world(deps);
    await w.job();
    await w.open();
    const args = JSON.parse(w.cards()[0]!.args) as Record<string, unknown>;
    w.store.codingPrOpener = () => {
      throw new Error('invented');
    };
    w.store.decide(w.cards()[0]!.id, 'approve', 'owner');
    for (const n of [2, 3]) {
      const card = w.store.runAction(w.store.ledger.openSortie('owner', 'Invented', 'trusted'), {
        tool: 'coding.push_pr',
        stage: 'production',
        args: { ...args, branch: `coding/f-001-t0${n}-742ada24` },
      });
      heldSteps(w.store.db);
      w.store.decide(card.approvalId!, 'approve', 'owner');
    }
    assert.equal(heldSteps(w.store.db).size, 3);
    return w;
  };

  it('it is asked once, and again after 5 minutes; then every hold is read', async () => {
    let asked = 0;
    let down = true;
    const w = await three({
      branchPr: async () => {
        asked++;
        if (down) throw new Error('invented: no answer');
        return null;
      },
    });
    const count = async (later: number) => {
      const before = asked;
      await w.pass(later);
      return asked - before;
    };
    assert.deepEqual([await count(0), await count(MINUTE), await count(4 * MINUTE)], [1, 0, 1]);
    down = false;
    assert.deepEqual([await count(5 * MINUTE), await count(MINUTE)], [3, 0]);
  });

  const ended = (w: { store: Store }) =>
    (w.store.db.prepare("SELECT step FROM step_holds WHERE why = 'pr-closed'").all() as { step: string }[]).map(
      (r) => r.step,
    );
  const closed = { number: 7, state: 'closed' } as const;

  it('one hold whose read always fails does not keep the others from being read', async () => {
    const w = await three({
      branchPr: async (_repo, branch) => {
        if (branch.includes('t01')) throw new Error('invented: no answer');
        return closed;
      },
    });
    await w.pass();
    assert.deepEqual(ended(w), []);
    await w.pass(5 * MINUTE);
    assert.equal(ended(w).length, 2);
  });

  it('a list of open PRs cut short is an answer: the other holds are read too, each every 10 minutes', async () => {
    const asked: string[] = [];
    const w = await three({
      branchPr: async (_repo, branch) => (asked.push(branch), branch.includes('t03') ? closed : null),
      taken: async () => {
        throw new TakenUnread('invented', false, 200);
      },
    });
    await w.pass();
    assert.deepEqual([asked.length, ended(w)], [3, ['alpha:F-001-T03']]);
    await w.pass(MINUTE);
    assert.equal(asked.length, 3);
    await w.pass(10 * MINUTE);
    assert.equal(asked.length, 5);
  });
});
