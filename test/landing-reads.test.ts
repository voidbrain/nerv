// B-516-T16: the Landing zone asks GitHub's GraphQL only for what changed. A free REST look (an ETag, so an unchanged
// list costs nothing) says which PRs moved; a merged one is read once and kept, an open one's checks are read again. The
// view is the one a full read gives. Below the reserve it asks nothing and keeps what it has. A fake gh; invented data.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';
import { GithubLimit } from '../src/github-limit.ts';
import { LandingZoneReader, type LandingZoneView } from '../src/landing-zone.ts';
// @ts-expect-error a plain ES module tool without types
import { buildComment } from '../tools/post-review.mjs';

const START = Date.parse('2030-01-08T09:00:00Z');
const CYCLE = 5 * 60_000;
type Row = Record<string, unknown> & { number: number; state: string; updatedAt: string; headRefOid: string };
const pr = (number: number, extra: Partial<Row> = {}): Row => ({
  number,
  title: `Invented ${number}`,
  state: 'MERGED',
  isDraft: false,
  isCrossRepository: false,
  mergeable: 'MERGEABLE',
  mergeStateStatus: 'CLEAN',
  headRefOid: number.toString(16).padStart(40, '0'),
  headRefName: `coding/job-${number}`,
  baseRefName: 'main',
  headRepositoryOwner: { login: 'voidbrain' },
  createdAt: '2030-01-08T07:00:00Z',
  mergedAt: extra.state === 'OPEN' ? null : '2030-01-08T08:00:00Z',
  updatedAt: '2030-01-08T08:00:00Z',
  statusCheckRollup: [{ name: 'unit', status: 'COMPLETED', conclusion: 'SUCCESS' }],
  reviewDecision: '',
  comments: [],
  commits: [],
  ...extra,
});
const running = [{ name: 'unit', status: 'IN_PROGRESS', conclusion: '' }];

/** GitHub with one repository: `prs`, newest first. Its look answers 304 to the ETag of an unchanged list. */
function github(...prs: Row[]) {
  const g = {
    prs,
    calls: [] as string[],
    down: false,
    run: (args: string[]): string => {
      if (args[0] === 'api') {
        const body = JSON.stringify(
          g.prs.slice(0, 30).map((p) => ({
            number: p.number,
            state: p.state === 'OPEN' ? 'open' : 'closed',
            merged_at: p.mergedAt,
            updated_at: p.updatedAt,
            head: { sha: p.headRefOid },
          })),
        );
        assert.match(
          args.find((a) => a.startsWith('repos/'))!,
          /^repos\/voidbrain\/alpha\/pulls\?/,
        );
        const tag = `W/"${createHash('sha256').update(body).digest('hex')}"`;
        if (args.includes(`If-None-Match: ${tag}`)) {
          g.calls.push('look 304');
          throw Object.assign(new Error('gh: HTTP 304'), { stdout: 'HTTP/2.0 304 Not Modified\r\n\r\n' });
        }
        g.calls.push('look');
        return `HTTP/2.0 200 OK\r\nEtag: ${tag}\r\n\r\n${body}`;
      }
      const fields = args[args.indexOf('--json') + 1]!.split(',');
      const only = (p: Row) => Object.fromEntries(Object.entries(p).filter(([k]) => fields.includes(k)));
      if (args[1] === 'list') {
        g.calls.push('list');
        return JSON.stringify(g.prs.slice(0, 30).map(only));
      }
      g.calls.push(`view ${args[2]}${fields.includes('commits') ? ' whole' : ''}`);
      return JSON.stringify(only(g.prs.find((p) => String(p.number) === args[2])!));
    },
    change(number: number, to: Partial<Row>) {
      g.prs = g.prs.map((p) => (p.number === number ? { ...p, ...to } : p));
    },
    /** The calls since the last time. */
    asked: () => g.calls.splice(0),
  };
  return g;
}
const repos = { allowlist: () => ['alpha'], solution: async () => ['alpha'] };
const none = () => null;

function setup(g: ReturnType<typeof github>, spare?: () => Promise<boolean>) {
  const clock = { now: START };
  const make = () =>
    new LandingZoneReader(
      (args) => g.run(args),
      () => clock.now,
      none,
      undefined,
      undefined,
      spare,
    );
  const reader = make();
  return {
    clock,
    next: async () => {
      clock.now += CYCLE;
      return reader.read(repos);
    },
    read: () => reader.read(repos),
    /** What a reader that knows nothing yet says: the whole list. */
    whole: async () => {
      const view = await make().read(repos);
      g.asked();
      return view;
    },
  };
}

describe('B-516-T16 the Landing zone reads what changed', () => {
  it('an unchanged list of merged PRs costs one look, and then nothing', async () => {
    const g = github(pr(3), pr(2), pr(1, { state: 'CLOSED', mergedAt: null }));
    const z = setup(g);
    const first = await z.read();
    assert.deepEqual(g.asked(), ['list']);
    assert.deepEqual(await z.next(), first);
    assert.deepEqual(g.asked(), ['look']);
    assert.deepEqual(await z.next(), first);
    assert.deepEqual(g.asked(), ['look 304']);
  });

  it('an open PR is read again whole each time, since its checks change without its time; the others are not', async () => {
    const g = github(pr(3, { state: 'OPEN', statusCheckRollup: running }), pr(2), pr(1));
    const z = setup(g);
    await z.read();
    await z.next();
    g.asked();
    // A check that ends does not change the PR's own time.
    g.change(3, { statusCheckRollup: [{ name: 'unit', status: 'COMPLETED', conclusion: 'FAILURE' }] });
    const view = await z.next();
    assert.deepEqual(g.asked(), ['look 304', 'view 3 whole']);
    assert.equal(view.state === 'ready' && view.prs.find((p) => p.number === 3)!.status, 'failed');
    assert.deepEqual(view, await z.whole());
  });

  it('a PR that changed is read whole, a new one joins and the oldest leaves, as in a full read', async () => {
    const g = github(...Array.from({ length: 30 }, (_, i) => pr(40 - i)));
    const z = setup(g);
    await z.read();
    await z.next();
    g.asked();
    g.change(38, { updatedAt: '2030-01-08T09:07:00Z', title: 'Invented, renamed' });
    g.prs = [pr(41, { state: 'OPEN', updatedAt: '2030-01-08T09:08:00Z', statusCheckRollup: running }), ...g.prs];
    const view = await z.next();
    assert.deepEqual(g.asked(), ['look', 'view 41 whole', 'view 38 whole']);
    assert.deepEqual(view, await z.whole());
    assert.equal(view.state === 'ready' && view.prs.length, 30);
  });

  it('a PR that merged or got a verdict says so in the next read, and is then kept', async () => {
    const g = github(pr(3, { state: 'OPEN' }), pr(2));
    const z = setup(g);
    await z.read();
    g.change(3, { state: 'MERGED', mergedAt: '2030-01-08T09:03:00Z', updatedAt: '2030-01-08T09:03:00Z' });
    const view = await z.next();
    assert.deepEqual(g.asked().slice(1), ['look', 'view 3 whole']);
    assert.equal(view.state === 'ready' && view.prs.find((p) => p.number === 3)!.status, 'merged');
    assert.deepEqual(view, await z.whole());
    await z.next();
    assert.deepEqual(g.asked(), ['look 304']);
  });

  it('many changes at once are one list', async () => {
    const g = github(...Array.from({ length: 30 }, (_, i) => pr(40 - i)));
    const z = setup(g);
    await z.read();
    for (let n = 11; n <= 40; n++) g.change(n, { updatedAt: '2030-01-08T09:07:00Z' });
    const view = await z.next();
    assert.deepEqual(g.asked(), ['list', 'look', 'list']);
    assert.deepEqual(view, await z.whole());
  });

  it('after any mix of changes the view is the one a full read gives', async () => {
    let seed = 7;
    const pick = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const head = () =>
      pick(2 ** 30)
        .toString(16)
        .padStart(40, '0');
    const g = github(...Array.from({ length: 30 }, (_, i) => pr(30 - i, i < 6 ? { state: 'OPEN' } : {})));
    const z = setup(g);
    await z.read();
    const seen = new Set<string>();
    for (let cycle = 1; cycle <= 60; cycle++) {
      const updatedAt = new Date(z.clock.now + 60_000).toISOString();
      for (let i = pick(4); i > 0; i--) {
        const at = g.prs[pick(12)]!;
        const verdict = (head: string, word: string) => ({
          author: { login: 'voidbrain' },
          authorAssociation: 'OWNER',
          createdAt: updatedAt,
          body: buildComment({ verdict: word, head, kind: 'quick', findings: `Invented finding ${cycle}.` }),
        });
        const change = [
          { statusCheckRollup: [running, pr(1).statusCheckRollup][pick(2)] }, // no new time: GitHub gives none
          { updatedAt, headRefOid: head() },
          { updatedAt, title: `Renamed ${cycle}`, isDraft: pick(2) === 0 },
          { updatedAt, state: 'MERGED', mergedAt: updatedAt },
          { updatedAt, state: 'CLOSED', mergedAt: null },
          { updatedAt, comments: [verdict(at.headRefOid, ['APPROVE', 'CHANGES'][pick(2)]!)] },
          { updatedAt, reviewDecision: 'CHANGES_REQUESTED' },
        ][pick(7)]!;
        const checks = 'statusCheckRollup' in change && at.state === 'MERGED' && at.statusCheckRollup === running;
        if (at.state === 'OPEN' || checks || 'title' in change || 'comments' in change)
          g.change(at.number, change as Partial<Row>);
      }
      if (pick(3) === 0) g.prs = [pr(g.prs[0]!.number + 1, { state: 'OPEN', updatedAt }), ...g.prs];
      const view = await z.next();
      assert.deepEqual(view, await z.whole(), `cycle ${cycle}`);
      for (const p of view.state === 'ready' ? view.prs : []) {
        seen.add(p.status);
        if (p.sentBack) seen.add('sent back');
        if (p.reviewed) seen.add(p.reviewed);
      }
    }
    for (const word of ['merged', 'closed', 'sent back', 'approved', 'outdated']) assert.ok(seen.has(word), word);
  });

  it('below the reserve it asks GraphQL nothing and keeps what it has, and goes on once there is room', async () => {
    const g = github(pr(3, { state: 'OPEN', statusCheckRollup: running }), pr(2));
    let room = true;
    const z = setup(g, async () => room);
    const first = await z.read();
    g.asked();
    room = false;
    g.change(2, { updatedAt: '2030-01-08T09:07:00Z', title: 'Invented, renamed' });
    assert.deepEqual(await z.next(), first);
    assert.deepEqual(g.asked(), ['look']);
    room = true;
    assert.deepEqual(await z.next(), await z.whole());
  });

  const sentBack = (head: string) => [
    {
      author: { login: 'voidbrain' },
      authorAssociation: 'OWNER',
      body: buildComment({ verdict: 'CHANGES', head, kind: 'quick', findings: 'Invented finding.' }),
    },
  ];
  const find = (view: LandingZoneView, n: number) =>
    view.state === 'ready' ? view.prs.find((p) => p.number === n) : undefined;

  it('a verdict given between the look and the read of its PR is seen', async () => {
    const g = github(pr(3, { state: 'OPEN' }), pr(2));
    const z = setup(g);
    await z.read();
    await z.next();
    const { run } = g;
    let once = true;
    g.run = (args) => {
      if (args[1] === 'view' && once) {
        once = false;
        g.change(3, { updatedAt: '2030-01-08T09:10:01Z', comments: sentBack(pr(3).headRefOid) });
      }
      return run(args);
    };
    assert.ok(find(await z.next(), 3)?.sentBack);
    assert.ok(find(await z.next(), 3)?.sentBack);
  });

  it('a verdict missed because GitHub was slow once is seen in the next read', async () => {
    const g = github(pr(3, { state: 'OPEN' }), pr(2));
    const z = setup(g);
    await z.read();
    g.change(3, { updatedAt: '2030-01-08T09:04:00Z', comments: sentBack(pr(3).headRefOid) });
    const { run } = g;
    let once = true;
    g.run = (args) => {
      if (args[1] !== 'view' || !once) return run(args);
      once = false;
      throw Object.assign(new Error('slow'), { killed: true });
    };
    await z.next();
    assert.ok(find(await z.next(), 3)?.sentBack);
  });

  it('a train that merged while a check ran is read until the check ends, for a day at most', async () => {
    const train = { headRefName: 'train/1-2', statusCheckRollup: running };
    const g = github(pr(3, { state: 'OPEN', ...train }), pr(2), pr(1));
    const z = setup(g);
    await z.read();
    g.change(3, { state: 'MERGED', mergedAt: '2030-01-08T09:04:00Z', updatedAt: '2030-01-08T09:04:00Z' });
    await z.next();
    g.change(3, { statusCheckRollup: [{ name: 'unit', status: 'COMPLETED', conclusion: 'FAILURE' }] });
    const view = await z.next();
    assert.deepEqual(view, await z.whole());
    assert.equal(view.state === 'ready' && view.trains[0]?.checks, 'failed');
    await z.next();
    assert.deepEqual(g.asked(), ['look 304']);
    g.change(2, { updatedAt: '2030-01-08T09:20:00Z', statusCheckRollup: running });
    await z.next();
    z.clock.now += 24 * 3_600_000;
    g.asked();
    await z.next();
    assert.deepEqual(g.asked(), ['look 304'], 'a check that never ends is let go');
  });

  it('a named PR outside the newest 30 keeps what is known of it when its read is refused', async () => {
    const g = github(...Array.from({ length: 31 }, (_, i) => pr(40 - i, i === 30 ? { state: 'OPEN' } : {})));
    const clock = { now: START };
    let room = true;
    const reader = new LandingZoneReader(
      (args) => g.run(args),
      () => clock.now,
      none,
      undefined,
      undefined,
      async () => room,
    );
    const next = async () => {
      clock.now += CYCLE;
      return find(await reader.read(repos, [{ repo: 'alpha', pr: 10 }]), 10);
    };
    const first = await next();
    assert.ok(first);
    const { run } = g;
    g.run = (args) => {
      if (args[0] === 'api') return run(args);
      throw Object.assign(new Error('gh'), { stderr: 'GraphQL: API rate limit already exceeded for user ID 1.' });
    };
    assert.deepEqual(await next(), first);
    room = false;
    assert.deepEqual(await next(), first);
  });

  it("a look refused for REST's own limit does not become a full list", async () => {
    const g = github(pr(3), pr(2));
    const z = setup(g);
    const first = await z.read();
    g.asked();
    const { run } = g;
    g.run = (args) => {
      if (args[0] !== 'api') return run(args);
      throw Object.assign(new Error('gh'), { stderr: 'gh: API rate limit exceeded for user ID 1. (HTTP 403)' });
    };
    assert.deepEqual(await z.next(), first);
    assert.deepEqual(g.asked(), []);
  });

  it('a read refused for the limit keeps what it has', async () => {
    const g = github(pr(3, { state: 'OPEN' }), pr(2));
    const z = setup(g);
    const first = await z.read();
    const { run } = g;
    g.run = (args) => {
      if (args[0] === 'api') return run(args);
      throw Object.assign(new Error('gh'), { stderr: 'GraphQL: API rate limit already exceeded for user ID 1.' });
    };
    assert.deepEqual(await z.next(), first);
  });

  it('below the reserve with nothing read yet it says why, in plain words', async () => {
    const g = github(pr(2));
    const view = await setup(g, async () => false).read();
    assert.deepEqual(view, {
      state: 'failed',
      reason: "GitHub's hourly request limit is nearly used up: the pull requests are read again when it renews",
    });
    assert.deepEqual(g.asked(), []);
  });
});

/** GitHub's answer to a question of ours, with its headers. */
const says = (remaining: number, reset: number, resource = 'graphql') =>
  `HTTP/2.0 200 OK\r\nX-Ratelimit-Limit: 5000\r\nX-Ratelimit-Remaining: ${remaining}\r\nX-Ratelimit-Reset: ${reset / 1000}\r\nX-Ratelimit-Resource: ${resource}\r\n\r\n{}`;

describe("B-516-T16 what is left of GitHub's limit", () => {
  const setup = (answers: (string | Error)[]) => {
    const clock = { now: START };
    const asked: string[][] = [];
    const limit = new GithubLimit(
      async (args) => {
        asked.push(args);
        const answer = answers.shift() ?? new Error('no answer');
        if (answer instanceof Error) throw answer;
        return answer;
      },
      () => clock.now,
    );
    return { clock, asked, limit };
  };
  const reset = START + 20 * 60_000;

  it("is asked once for all readers at a time, and its answer's headers say it", async () => {
    const { limit, asked, clock } = setup([says(3000, reset), says(900, reset)]);
    assert.deepEqual(await Promise.all([limit.spare(), limit.spare()]), [true, true]);
    assert.equal(asked.length, 1);
    assert.deepEqual(asked[0]!.slice(0, 3), ['api', 'graphql', '-i']);
    assert.equal(await limit.spare(), true);
    assert.equal(asked.length, 1, 'kept for a while');
    assert.equal(limit.short(), null);
    clock.now += CYCLE;
    assert.equal(await limit.spare(), false);
    assert.deepEqual(limit.short(), { remaining: 900, resetAt: reset });
  });

  it('once short it asks nothing more until the limit renews', async () => {
    const { limit, asked, clock } = setup([says(0, reset), says(5000, reset + 3_600_000)]);
    assert.equal(await limit.spare(), false);
    clock.now = reset - 1;
    assert.equal(await limit.spare(), false);
    assert.equal(asked.length, 1);
    clock.now = reset + 1;
    assert.equal(limit.short(), null);
    assert.equal(await limit.spare(), true);
  });

  it("learns from another call's answer, and an answer of the REST limit says nothing about it", async () => {
    const { limit, asked } = setup([]);
    limit.note(says(12, reset));
    limit.note(says(4900, reset, 'core'));
    assert.equal(await limit.spare(), false);
    assert.equal(asked.length, 0);
  });

  it('GitHub answers from two counts with their own renewal: the lower one holds until it renews', async () => {
    const { limit, asked, clock } = setup([says(4000, reset + 5 * 60_000)]);
    limit.note(says(14, reset));
    limit.note(says(2600, reset - 5 * 60_000));
    assert.deepEqual(limit.short(), { remaining: 14, resetAt: reset });
    assert.equal(await limit.spare(), false);
    assert.equal(asked.length, 0);
    clock.now = reset + 1;
    assert.equal(await limit.spare(), true);
  });

  const refusal = Object.assign(new Error('gh'), {
    stderr: 'GraphQL: API rate limit already exceeded for user ID 1.',
  });

  /** A reader that tries each minute for 20 minutes, and is refused each time. */
  const refused = async (answers: (string | Error)[]) => {
    const { limit, asked, clock } = setup(answers);
    let tried = 0;
    const gh = limit.heard(async () => {
      tried++;
      throw refusal;
    });
    for (let minute = 0; minute < 20; minute++) {
      if (await limit.spare()) await assert.rejects(gh(['pr', 'list']));
      clock.now += 60_000;
    }
    return { limit, clock, asked: asked.length, tried };
  };

  it('a read that GitHub refuses for its limit is not tried again before the limit renews', async () => {
    const { limit, clock, asked, tried } = await refused([
      says(3000, reset + 1),
      says(0, reset + 1),
      says(5000, reset),
    ]);
    assert.deepEqual([tried, asked], [1, 2]);
    clock.now = reset + 2;
    assert.equal(await limit.spare(), true);
  });

  it('nor each minute when the answer comes from the other count, which has room', async () => {
    const { asked, tried } = await refused(Array.from({ length: 40 }, () => says(4000, START + 50 * 60_000)));
    assert.deepEqual([tried, asked <= 4], [2, true]);
  });

  it("a refusal of REST's own limit says nothing about this one", async () => {
    const { limit } = setup([says(4000, reset)]);
    const rest = limit.heard(async () => Promise.reject(refusal));
    await assert.rejects(rest(['api', '-i', 'repos/voidbrain/alpha/pulls']));
    await assert.rejects(rest(['run', 'list', '--repo', 'voidbrain/alpha']));
    assert.equal(await limit.spare(), true);
  });

  it('holds nobody when GitHub does not say, and hears a refusal of gh', async () => {
    const silent = setup([]);
    assert.equal(await silent.limit.spare(), true);
    const refused = setup([Object.assign(new Error('gh'), { stdout: says(0, reset) })]);
    assert.equal(await refused.limit.spare(), false);
  });
});
