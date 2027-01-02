// F-192-T04: a review job for each pull request that needs one. A fake GitHub answers as gh does and a fake reader
// gives the verdicts, so what is tested is NERV's part: who is read, by which model, what is recorded, written on the
// PR and told to the owner, and that nothing but a whole verdict is ever an approval. Neutral invented data.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { REVIEW_LATE_MS, REVIEW_LIMIT_MS, reviewStand, type ReviewVerdict } from '../src/pr-reviews.ts';
import { NoVerdict } from '../src/review-run.ts';
import { reviewCommand } from '../src/cli-review.ts';
import { job, sha, T0, world, type FakePr } from './fixtures/review-world.ts';

/** Only main was merged into PR 1 after its approval. */
const onlyMainMerged = (w: ReturnType<typeof world>) =>
  Object.assign(w.prs[0]!, {
    head: sha('b'),
    commits: [{ oid: sha('a') }, { oid: sha('b'), title: "Merge branch 'main' into coding/job-1" }],
  });

describe('a review job for each pull request', () => {
  it('an approved job PR: the verdict names its commit, is written once, and the draft is ready', async () => {
    const w = world([job(1)]);
    await w.look();
    assert.equal(w.row(1)!.state, 'approved');
    assert.equal(w.comments.length, 1);
    assert.match(w.comments[0]!.body, new RegExp(`^Review verdict: APPROVE\nhead ${sha('a')}\nReviewer: design\n`));
    assert.equal(w.prs[0]!.draft, false);
    await w.look();
    assert.equal(w.tasks.length, 1, 'a commit is read once');
    assert.equal(w.comments.length, 1);
  });

  it('changes asked: the verdict names the finding and calls nobody, and the PR stays a draft', async () => {
    const w = world([job(1)]);
    w.state.answer = 'CHANGES';
    await w.look();
    assert.equal(w.row(1)!.state, 'changes');
    assert.match(w.comments[0]!.body, /^Review verdict: CHANGES\n/);
    assert.match(w.comments[0]!.body, /src\/a\.ts:3/);
    assert.doesNotMatch(w.comments[0]!.body, /@someone/);
    assert.equal(w.prs[0]!.draft, true);
  });

  // bricks #787 and nerv #2977, 2026-12-30: a model's approval never stands in for the owner's answer.
  describe("a PR that waits for the owner's answer keeps its verdict and stays a draft", () => {
    const mine = { status: 'planned', dependsOn: ['F-050-T02'], effort: {} };
    const his = (status: string, more = {}) => ({ status, dependsOn: [], effort: { ownerKind: 'decision', ...more } });
    const pr = (more: Partial<FakePr> = {}) => job(1, { branch: 'coding/f-050-t01-d5fbc99d', ...more });

    it('its step waits for a step of the owner; his answer on main lets it go', async () => {
      const w = world([pr()]);
      Object.assign(w.steps, { 'alpha:F-050-T01': mine, 'alpha:F-050-T02': his('planned') });
      await w.look();
      await w.look();
      assert.equal(w.row(1)!.state, 'approved');
      assert.equal(w.comments.length, 1);
      assert.equal(w.prs[0]!.draft, true);
      assert.match(
        reviewCommand(['list'], () => w.reviews),
        /approved.*waits for the owner's answer: F-050-T02/,
      );
      w.steps['alpha:F-050-T02'] = his('closed');
      await w.look();
      assert.equal(w.prs[0]!.draft, false);
      assert.doesNotMatch(
        reviewCommand(['list'], () => w.reviews),
        /waits for the owner/,
      );
    });

    it('a mark in its text says so, though no step does', async () => {
      const w = world([pr({ body: 'Invented.\n\nWaits for the owner: is the draft right?\n' })]);
      await w.look();
      assert.equal(w.row(1)!.state, 'approved');
      assert.equal(w.prs[0]!.draft, true);
      w.prs[0]!.body = 'Invented.';
      await w.look();
      assert.equal(w.prs[0]!.draft, false);
    });

    it('a PR cannot take the owner step away, or call it answered, in its own copy of the backlog', async () => {
      const w = world([pr()]);
      Object.assign(w.steps, {
        'alpha:F-050-T01': mine,
        'alpha:F-050-T02': his('planned'),
        [`${sha('a')}:F-050-T01`]: { ...mine, dependsOn: [] },
        [`${sha('a')}:F-050-T02`]: his('closed'),
      });
      await w.look();
      assert.equal(w.prs[0]!.draft, true);
    });

    it('it may add one; an owner step of another project counts, and one he did but has time left on', async () => {
      const added = world([pr()]);
      added.steps['alpha:F-050-T01'] = { ...mine, dependsOn: [] };
      added.steps[`${sha('a')}:F-050-T01`] = mine;
      added.steps[`${sha('a')}:F-050-T02`] = his('planned');
      const other = world([pr()]);
      other.steps['alpha:F-050-T01'] = { ...mine, dependsOn: ['clay:F-006-T01'] };
      other.steps['clay:F-006-T01'] = his('implemented', { ownerHours: 0.1 });
      for (const w of [added, other]) {
        await w.look();
        assert.equal(w.prs[0]!.draft, true);
      }
    });

    it('the owner looks at it after the merge: that step waits for this one, and does not hold it', async () => {
      const w = world([pr()]);
      Object.assign(w.steps, {
        'alpha:F-050-T01': { ...mine, dependsOn: [] },
        'alpha:F-050-T02': { ...his('planned'), dependsOn: ['F-050-T01'], category: 'owner-check' },
      });
      await w.look();
      assert.equal(w.prs[0]!.draft, false);
    });

    it('a backlog that cannot be read keeps it a draft until it can', async () => {
      const w = world([pr()]);
      Object.defineProperty(w.steps, 'alpha:F-050-T01', {
        configurable: true,
        get: () => {
          throw new Error('Command failed: gh');
        },
      });
      await w.look();
      assert.equal(w.prs[0]!.draft, true);
      Object.defineProperty(w.steps, 'alpha:F-050-T01', { value: undefined });
      await w.look();
      assert.equal(w.prs[0]!.draft, false);
    });
  });

  it('new work after an approval is a draft again, and has a review of its own', async () => {
    const w = world([job(1)]);
    await w.look();
    Object.assign(w.prs[0]!, { head: sha('b'), commits: [{ oid: sha('a') }, { oid: sha('b') }] });
    w.state.answer = 'CHANGES';
    await w.look();
    assert.deepEqual(
      w.reviews.of('alpha', 1).map((r) => [r.head, r.state]),
      [
        [sha('a'), 'approved'],
        [sha('b'), 'changes'],
      ],
    );
    assert.equal(w.prs[0]!.draft, true);
  });

  it('only main merged in: the approval stays when the change is the same, and only then', async () => {
    for (const [same, reads] of [
      [true, 1],
      [false, 2],
    ] as const) {
      const w = world([job(1)]);
      await w.look();
      Object.assign(w.prs[0]!, {
        head: sha('b'),
        commits: [{ oid: sha('a') }, { oid: sha('b'), title: "Merge branch 'main' into coding/job-1" }],
        diffs: { [sha('a')]: 'diff --git a/x b/x\n+x\n', [sha('b')]: `diff --git a/x b/x\n+${same ? 'x' : 'y'}\n` },
      });
      await w.look();
      assert.equal(w.tasks.length, reads);
    }
  });

  it('F-260-T10: an approved commit GitHub can never compare is said once, and the PR is read again from main', async (t) => {
    const said = t.mock.method(console, 'error', () => undefined);
    const w = world([job(1)]);
    await w.look();
    onlyMainMerged(w);
    w.state.gone = [sha('a')];
    for (let i = 0; i < 3; i++) await w.look();
    assert.equal(w.tasks.length, 2, 'read again, once');
    const lines = said.mock.calls.map((c) => String(c.arguments[0]));
    assert.equal(lines.length, 1, lines.join('\n'));
    assert.match(lines[0]!, /alpha#1.*cannot compare/);
  });

  it('F-260-T10: a new commit GitHub does not know yet is asked again, and the approval then stays', async (t) => {
    t.mock.method(console, 'error', () => undefined);
    const w = world([job(1)]);
    await w.look();
    onlyMainMerged(w);
    w.state.gone = [sha('b')];
    await w.look();
    w.state.gone = [];
    await w.look();
    assert.equal(w.tasks.length, 1);
  });

  it('records alone need none; a path that is risky on main is security, whatever the stored class was', async () => {
    const w = world([job(1, { files: ['docs/work/a.md'] }), job(2, { files: ['docs/work/a.md', 'src/gate.ts'] })]);
    await w.look();
    assert.equal(w.row(1), undefined);
    assert.equal(w.row(2)!.class, 'security');
  });

  it('what a security review found is counted on GitHub and kept for the owner', async () => {
    const w = world([job(1, { files: ['src/gate.ts'] })]);
    w.state.answer = 'CHANGES';
    await w.look();
    assert.doesNotMatch(w.comments[0]!.body, /twice/);
    assert.match(w.comments[0]!.body, /1 finding not written here/);
    assert.match(w.notices[0]!, /nerv review show alpha#1/);
    assert.doesNotMatch(w.notices[0]!, /twice/);
    assert.match(
      reviewCommand(['show', 'alpha#1'], () => w.reviews),
      /twice/,
    );
  });

  it('leaves alone a fork, a train, a draft of a person, one of a bot, a red, running or conflicting one', async () => {
    const w = world([
      job(1, { fork: true }),
      job(2, { branch: 'train/3-4', draft: false }),
      job(3, { branch: 'feat/x' }),
      job(4, { checks: 'FAILURE' }),
      job(5, { checks: 'PENDING' }),
      job(6, { mergeable: 'CONFLICTING' }),
      job(7, { checks: null }),
      job(9, { branch: 'dependabot/npm/a', draft: false, author: 'dependabot' }),
    ]);
    await w.look();
    assert.deepEqual(w.tasks, []);
  });

  it('a draft whose record does not fit is read all the same, and stays a draft when it is approved', async () => {
    const w = world([job(1, { body: "**The step's record does not fit this result**\n\n- x" })]);
    await w.look();
    assert.deepEqual([w.row(1)!.state, w.comments.length, w.prs[0]!.draft], ['approved', 1, true]);
  });

  it('an approved draft is ready once its text says no more that its record does not fit', async () => {
    const w = world([job(1, { body: "**The step's record does not fit this result**\n\n- x" })]);
    await w.look();
    await w.look();
    w.prs[0]!.body = 'Invented.';
    await w.look();
    assert.deepEqual([w.prs[0]!.draft, w.comments.length, w.tasks.length], [false, 1, 1]);
    w.prs[0]!.draft = true;
    await w.look();
    assert.equal(w.prs[0]!.draft, true, 'a person made it a draft again');
  });

  it('a job that changed only records needs no review: its draft is ready, unless it waits for the owner', async () => {
    const files = ['docs/work/a.md'];
    const w = world([
      job(1, { files }),
      job(2, { files, body: 'Waits for the owner: is it right?' }),
      job(3, { files, body: "**The step's record does not fit this result**\n\n- x" }),
    ]);
    await w.look();
    assert.deepEqual([w.tasks.length, w.prs.map((p) => p.draft)], [0, [false, true, true]]);
  });

  it('one that changed only records and that somebody made a draft again stays one', async () => {
    const w = world([job(1, { files: ['docs/work/a.md'], held: true })]);
    await w.look();
    assert.equal(w.prs[0]!.draft, true);
  });

  it('a PR of any agent is read too, and its draft state is its author’s', async () => {
    const w = world([job(1, { branch: 'feat/x', draft: false })]);
    w.state.answer = 'CHANGES';
    await w.look();
    assert.equal(w.row(1)!.state, 'changes');
    assert.equal(w.prs[0]!.draft, false);
  });
});

describe('the reader is never the builder', () => {
  const by = (name: string) => [
    { oid: sha('a'), message: `A change\n\nCo-Authored-By: ${name} <noreply@example.com>` },
  ];
  for (const [what, more, model] of [
    ['built by Sonnet', { commits: by('Claude Sonnet 5.5') }, 'claude-opus-5-6'],
    ['built by Opus 5.6', { commits: by('Claude Opus 5.6') }, 'claude-opus-5-5'],
    ['built by nobody knows which', {}, 'claude-opus-5-5'],
    [
      'built by Opus 5.6, mechanical',
      { commits: by('Claude Opus 5.6'), files: ['package-lock.json'] },
      'claude-sonnet-5-5',
    ],
  ] as const)
    it(`${what}: read by ${model}`, async () => {
      const w = world([job(1, more as Partial<FakePr>)]);
      await w.look();
      assert.equal(w.tasks[0]!.model, model);
      assert.match(w.row(1)!.why!, /built by/);
    });

  it('a commit that names no model counts as the usual model’s, beside commits that name theirs', async () => {
    const w = world([job(1, { commits: [...by('Claude Sonnet 5.5'), { oid: sha('b') }] })]);
    await w.look();
    assert.equal(w.tasks[0]!.model, 'claude-opus-5-5');
    assert.match(w.row(1)!.why!, /built by claude-opus-5-6, claude-sonnet-5-5/);
  });

  it('the model of NERV’s own run counts, although no commit names it', async () => {
    const w = world([job(1, { commits: by('Claude Sonnet 5.5') })], { ranOn: () => ['claude-opus-5-6'] });
    await w.look();
    assert.equal(w.tasks[0]!.model, 'claude-opus-5-5');
  });

  it('a run of NERV with no recorded model counts as the usual one’s, whatever its commits name', async () => {
    for (const ran of [null, '', 'default']) {
      const w = world([job(1, { commits: by('Claude Sonnet 5.5') })], { ranOn: () => ['claude-sonnet-5-5', ran] });
      await w.look();
      assert.equal(w.tasks[0]!.model, 'claude-opus-5-5', String(ran));
    }
  });

  it('no strong model left: it waits, turns late, and the owner is told once', async () => {
    const w = world([job(1, { commits: [...by('Claude Opus 5.6'), ...by('Claude Opus 5.5')].map((c) => c) })]);
    await w.look();
    assert.deepEqual(w.tasks, []);
    assert.match(w.row(1)!.note!, /no model of the needed strength/);
    w.state.now += REVIEW_LATE_MS + 1;
    await w.look();
    await w.look();
    assert.equal(w.notices.length, 1);
    assert.match(w.notices[0]!, /alpha#1 has not begun yet/);
  });
});

describe('a reader that gives no verdict approves nothing', () => {
  const HOUR = 60 * 60_000;
  it('broken off three times: failed, told once, no word on the PR, and tried again only when asked', async () => {
    const w = world([job(1)]);
    w.state.answer = new NoVerdict('the reader was not done in 25 minutes', 500);
    for (let i = 0; i < 5; i++) {
      await w.look();
      w.state.now += 2 * HOUR;
    }
    assert.equal(w.tasks.length, 3);
    assert.deepEqual([w.row(1)!.state, w.row(1)!.tokens], ['failed', 1500]);
    assert.deepEqual(w.comments, []);
    assert.equal(w.prs[0]!.draft, true);
    assert.equal(w.notices.filter((n) => /failed in 3 tries/.test(n)).length, 1);
    w.state.answer = 'APPROVE';
    assert.match(
      reviewCommand(['again', 'alpha#1'], () => w.reviews, new Date(w.state.now)),
      /asked for again/,
    );
    await w.look();
    assert.equal(w.row(1)!.state, 'approved');
    assert.throws(() => reviewCommand(['again', 'alpha#1'], () => w.reviews), /has failed/, 'a verdict is final');
  });

  it('after one breaks off no other starts at once', async () => {
    const w = world([job(1), job(2), job(3)]);
    w.state.answer = new NoVerdict('signed out');
    await w.look();
    assert.ok(w.tasks.length <= 2, 'only those that ran together');
  });

  it('a stop of NERV in the middle: the review is tried again, never lost and never a yes', async () => {
    const w = world([job(1)], {
      read: (_p, _t, { signal }) =>
        new Promise((_, fail) => signal.addEventListener('abort', () => fail(new NoVerdict('NERV stopped it')))),
    });
    await w.jobs.tick();
    assert.equal(w.row(1)!.state, 'running');
    w.jobs.stop();
    await w.jobs.idle();
    assert.equal(w.row(1)!.state, 'running');
    const next = w.start();
    await next.tick();
    assert.deepEqual([w.row(1)!.state, w.row(1)!.tries], ['running', 2]);
    next.stop();
  });

  it('a verdict of another run than the one that is running counts for nothing', async () => {
    const w = world([]);
    const key = { repo: 'alpha', pr: 1, head: sha('a'), base: 'main' };
    const { id } = w.reviews.ask({ ...key, class: 'design', builders: ['x'] }, new Date(T0));
    const yes = { verdict: 'APPROVE', findings: [], tokens: 1 } satisfies ReviewVerdict;
    assert.equal(w.reviews.says(id, 'mine', yes, new Date(T0)), false, 'nothing runs');
    w.reviews.begins(id, { reader: 'mine', model: 'm', why: 'w' }, new Date(T0));
    assert.equal(w.reviews.says(id, 'other', yes, new Date(T0)), false);
    assert.equal(w.row(1)!.state, 'running');
  });

  it('says of itself that it is stuck or late', () => {
    const at = (state: 'running' | 'waiting', ms: number) => {
      const then = new Date(T0).toISOString();
      return reviewStand({ state, asked: then, started: then }, new Date(T0 + ms));
    };
    assert.equal(at('running', REVIEW_LIMIT_MS), 'running');
    assert.equal(at('running', REVIEW_LIMIT_MS + 3 * 60_000), 'stuck');
    assert.equal(at('waiting', REVIEW_LATE_MS), 'waiting');
    assert.equal(at('waiting', REVIEW_LATE_MS + 1), 'late');
    assert.equal(reviewStand({ state: 'running', asked: '', started: null }, new Date(T0)), 'stuck');
  });

  it('a new commit while it is read: that reader stops, and the new commit is asked for', async () => {
    let stopped = 0;
    const w = world([job(1)], {
      read: (_p, _t, { signal }) =>
        new Promise((_, fail) =>
          signal.addEventListener('abort', () => {
            stopped++;
            fail(new NoVerdict('NERV stopped it'));
          }),
        ),
    });
    await w.jobs.tick();
    w.prs[0]!.head = sha('b');
    await w.jobs.tick();
    assert.equal(stopped, 1);
    assert.deepEqual(
      w.reviews.of('alpha', 1).map((r) => r.state),
      ['gone', 'running'],
    );
    w.jobs.stop();
  });
});

describe('when readers may run', () => {
  it('a used-up window starts none, and says why; a used-up day is only told', async () => {
    const w = world([job(1)], { held: () => 'the limit is nearly used up' });
    await w.look();
    assert.deepEqual([w.tasks.length, w.row(1)!.note], [0, 'the limit is nearly used up']);
    const day = world([job(1), job(2), job(3)], { dayTokens: 2400, runTokens: 1500 });
    await day.look();
    assert.equal(day.tasks.length, 3); // F-192-T19: the day's amount stops no review
    assert.equal(day.notices.filter((n) => /last 24 hours/.test(n)).length, 1);
  });

  it('at most two at once, the riskiest first', async () => {
    let now = 0;
    let most = 0;
    const seen: number[] = [];
    const prs = [job(1), job(2), job(3), job(4, { files: ['src/gate.ts'] })];
    const w = world(prs, {
      read: async (_p, t) => {
        seen.push(t.pr);
        most = Math.max(most, ++now);
        await new Promise((r) => setTimeout(r, 5));
        now--;
        return { verdict: 'APPROVE', findings: [], tokens: 1, usage: [] };
      },
    });
    await w.look();
    assert.equal(most, 2);
    assert.equal(seen[0], 4);
    assert.equal(seen.length, 4);
  });

  it('not on a base that does not work now', async () => {
    const w = world([job(1)], { barred: () => 'another base is the active one' });
    await w.look();
    assert.deepEqual(w.calls, []);
  });

  it('many late ones are one message', async () => {
    const w = world(
      [1, 2, 3, 4, 5].map((n) => job(n)),
      { held: () => 'no room' },
    );
    await w.look();
    w.state.now += REVIEW_LATE_MS + 1;
    await w.look();
    assert.equal(w.notices.length, 1);
    assert.match(w.notices[0]!, /^5 reviews have not begun yet: alpha#1/);
  });

  it('GitHub does not take the comment: the verdict is kept, and written at the next look', async () => {
    let broken = true;
    const written: string[] = [];
    const w = world([job(1)], {
      comment: async (_r, _n, body) => {
        if (broken) throw new Error('gh ended with code 1');
        written.push(body);
      },
    });
    await w.look();
    assert.equal(w.row(1)!.state, 'approved');
    assert.equal(w.prs[0]!.draft, true);
    broken = false;
    await w.look();
    assert.equal(written.length, 1);
    assert.equal(w.prs[0]!.draft, false);
    assert.equal(w.tasks.length, 1);
  });
});
