// F-192-T04: a review job for each pull request that needs one. A fake GitHub answers as gh does and a fake reader
// gives the verdicts, so what is tested is NERV's part: who is read, by which model, what is recorded, written on the
// PR and told to the owner, and that nothing but a whole verdict is ever an approval. Neutral invented data.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { PrReviews, REVIEW_LATE_MS, REVIEW_LIMIT_MS, reviewStand, type ReviewVerdict } from '../src/pr-reviews.ts';
import { ReviewJobs, type ReviewJobsDeps } from '../src/review-jobs.ts';
import { NoVerdict, type ReviewTask } from '../src/review-run.ts';
import { reviewCommand } from '../src/cli-review.ts';

const sha = (c: string) => c.repeat(40);
const T0 = Date.parse('2030-01-08T09:00:00Z');

interface FakePr {
  number: number;
  head: string;
  branch: string;
  files: string[];
  draft?: boolean;
  fork?: boolean;
  base?: string;
  checks?: string | null;
  mergeable?: string;
  body?: string;
  author?: string;
  commits?: { oid: string; title?: string; message?: string; by?: string }[];
  /** The diff GitHub shows at each commit. */
  diffs?: Record<string, string>;
}

function world(prs: FakePr[], more: Partial<ReviewJobsDeps> = {}) {
  const calls: string[][] = [];
  const comments: { pr: number; body: string }[] = [];
  const notices: string[] = [];
  const tasks: ReviewTask[] = [];
  /** The steps in the projects' backlogs, by `repo:ID` on the main branch and by `commit:ID` on a PR. */
  const steps: Record<string, object> = {};
  const state = { now: T0, down: false, answer: 'APPROVE' as ReviewVerdict['verdict'] | Error };
  const find = (n: string | undefined) => prs.find((p) => String(p.number) === n)!;
  const gh = async (args: string[]): Promise<string> => {
    calls.push(args);
    if (state.down) throw new Error('Command failed: gh');
    if (args[1] === 'graphql')
      return JSON.stringify({
        data: {
          repository: {
            pullRequests: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: prs.map((p) => {
                const commits = p.commits ?? [{ oid: p.head }];
                return {
                  number: p.number,
                  title: `PR ${p.number}`,
                  body: p.body ?? '',
                  isDraft: p.draft ?? false,
                  isCrossRepository: p.fork ?? false,
                  headRefOid: p.head,
                  headRefName: p.branch,
                  baseRefName: p.base ?? 'main',
                  changedFiles: p.files.length,
                  mergeable: p.mergeable ?? 'MERGEABLE',
                  author: { login: p.author ?? 'voidbrain' },
                  commits: {
                    totalCount: commits.length,
                    nodes: commits.map((c) => ({
                      commit: {
                        oid: c.oid,
                        messageHeadline: c.title ?? 'A change',
                        message: c.message ?? c.title ?? 'A change',
                        committedDate: '2030-01-08T08:59:00Z',
                        author: { name: c.by ?? 'someone' },
                      },
                    })),
                  },
                  tip: {
                    nodes: [
                      { commit: { statusCheckRollup: p.checks === null ? null : { state: p.checks ?? 'SUCCESS' } } },
                    ],
                  },
                };
              }),
            },
          },
        },
      });
    if (args[0] === 'pr') {
      find(args[2]).draft = args.includes('--undo');
      return '';
    }
    const path = args.find((a) => a.startsWith('repos/')) ?? '';
    if (path.includes('/contents/.harness.json'))
      return JSON.stringify({ verification: { risk: ['src/gate.ts'], documentation: ['docs/**'] } });
    const step = /repos\/voidbrain\/([^/]+)\/contents\/docs\/work\/tasks\/([^.]+)\.json(?:\?ref=(.+))?$/.exec(path);
    if (step) {
      const kept = steps[`${step[3] && step[3] !== 'main' ? step[3] : step[1]}:${step[2]}`];
      if (!kept) throw Object.assign(new Error('Command failed: gh'), { stderr: 'gh: Not Found (HTTP 404)' });
      return JSON.stringify(kept);
    }
    const compared = /\/compare\/([^.]+)\.\.\.([0-9a-f]{40})$/.exec(path);
    if (compared && args.includes('.merge_base_commit.sha')) return `${sha('0')}\n`;
    if (compared) return prs.map((p) => p.diffs?.[compared[2]!]).find(Boolean) ?? 'diff --git a/x b/x\n+x\n';
    const pr = find(/\/pulls\/(\d+)/.exec(path)?.[1]);
    return path.includes('/files') ? pr.files.map((f) => JSON.stringify([f])).join('\n') : `${pr.head}\n`;
  };
  const db = new DatabaseSync(':memory:');
  const reviews = new PrReviews(db);
  const start = () =>
    new ReviewJobs({
      reviews,
      gh,
      comment: async (_repo, pr, body) => void comments.push({ pr, body }),
      repos: () => [{ id: 'alpha', localPath: '/alpha' }],
      ranOn: () => [],
      read: async (_path, task) => {
        tasks.push(task);
        if (state.answer instanceof Error) throw state.answer;
        const findings =
          state.answer === 'CHANGES'
            ? [{ where: 'src/a.ts:3', what: 'It asks @someone twice.', blocking: true, security: false }]
            : [];
        return { verdict: state.answer, findings, tokens: 1000, usage: [] };
      },
      held: () => null,
      here: () => true,
      notify: (m) => void notices.push(m),
      language: () => 'en',
      now: () => new Date(state.now),
      ...more,
    });
  const jobs = start();
  const look = async (j = jobs) => {
    await j.tick();
    await j.idle();
  };
  const row = (n: number) => reviews.of('alpha', n).at(-1);
  return { prs, calls, comments, notices, tasks, state, reviews, jobs, start, look, row, db, steps };
}

const job = (n: number, more: Partial<FakePr> = {}): FakePr => ({
  number: n,
  head: sha('a'),
  branch: `coding/job-${n}`,
  files: ['src/a.ts'],
  draft: true,
  ...more,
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

  it('records alone need none; a path that is risky on main is security, whatever the stored class was', async () => {
    const w = world([job(1, { files: ['docs/a.md'] }), job(2, { files: ['docs/a.md', 'src/gate.ts'] })]);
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

  it('leaves alone a fork, a train, a draft of a person, a red, running or conflicting one', async () => {
    const w = world([
      job(1, { fork: true }),
      job(2, { branch: 'train/3-4', draft: false }),
      job(3, { branch: 'feat/x' }),
      job(4, { checks: 'FAILURE' }),
      job(5, { checks: 'PENDING' }),
      job(6, { mergeable: 'CONFLICTING' }),
      job(7, { checks: null }),
      job(8, { body: "**The step's record does not fit this result**\n\n- x" }),
    ]);
    await w.look();
    assert.deepEqual(w.tasks, []);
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
    ['a bot', { author: 'dependabot' }, 'claude-opus-5-6'],
  ] as const)
    it(`${what}: read by ${model}`, async () => {
      const w = world([job(1, more as Partial<FakePr>)]);
      await w.look();
      assert.equal(w.tasks[0]!.model, model);
      assert.match(w.row(1)!.why!, /built by/);
    });

  it('the model of NERV’s own run counts, although no commit names it', async () => {
    const w = world([job(1, { commits: by('Claude Sonnet 5.5') })], { ranOn: () => ['claude-opus-5-6'] });
    await w.look();
    assert.equal(w.tasks[0]!.model, 'claude-opus-5-5');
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
  it('a used-up window or day starts none, and says why', async () => {
    const w = world([job(1)], { held: () => 'the limit is nearly used up' });
    await w.look();
    assert.deepEqual([w.tasks.length, w.row(1)!.note], [0, 'the limit is nearly used up']);
    const day = world([job(1), job(2), job(3)], { dayTokens: 1500 });
    await day.look();
    assert.equal(day.tasks.length, 2);
    assert.equal(day.notices.filter((n) => /start tomorrow/.test(n)).length, 1);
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
    const w = world([job(1)], { here: () => false });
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
