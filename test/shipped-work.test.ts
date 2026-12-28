// B-445 review of #2011: the freeze's reads of merged work are bounded. ShippedReader reads every repository at once
// under one shared deadline, well under B-441-T09's 10 s answer deadline; a repository that does not answer in time or
// fails is reported unread (its steps go in as normal jobs), and a failed read is kept for a while so the next freeze
// does not wait on it again. Invented data only.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { filesUnread, ShippedReader } from '../src/shipped-work.ts';

/** The repository and the limit of a call: the open list names them as options, the merged one as query variables. */
const repoOf = (args: string[]) =>
  (args.find((a) => a.startsWith('repo=')) ?? args[args.indexOf('--repo') + 1]!).replace(/^repo=|^voidbrain\//, '');
const limitOf = (args: string[]) =>
  Number(args.find((a) => a.startsWith('limit='))?.slice(6) ?? args[args.indexOf('--limit') + 1]);
const merged = (n: number) =>
  JSON.stringify([
    { number: n, title: `B-001-T0${n}: invented`, body: '', headRefName: 'x', files: [{ path: 'src/a.ts' }] },
  ]);

describe('B-445 ShippedReader bounds a freeze', () => {
  it(
    'reads the repositories in parallel and gives up on a slow one at the shared deadline',
    { timeout: 5000 },
    async () => {
      const started: string[] = [];
      const reader = new ShippedReader(
        async (args) => {
          const repo = repoOf(args);
          started.push(repo);
          if (repo === 'slow') return new Promise<string>(() => {});
          await new Promise((done) => setTimeout(done, 30));
          return merged(repo === 'alpha' ? 1 : 2);
        },
        { deadlineMs: 150 },
      );
      const t = Date.now();
      const { sources, unread } = await reader.read(['alpha', 'beta', 'slow']);
      assert.ok(Date.now() - t < 1000, 'the read was not bounded');
      assert.deepEqual(started.sort(), ['alpha', 'beta', 'slow']);
      assert.deepEqual(sources.map((s) => s.ref).sort(), ['PR #1', 'PR #2']);
      assert.equal(unread.length, 1);
      assert.equal(unread[0]!.repo, 'slow');
      assert.match(unread[0]!.why, /did not answer/);
    },
  );

  /** gh with `total` PRs, newest first: it gives as many as the limit asks for. */
  const openPrs = (total: number) => async (args: string[]) =>
    JSON.stringify(
      Array.from({ length: Math.min(total, limitOf(args)) }, (_, i) => ({
        number: total - i,
        title: `B-001-T01: invented ${total - i}`,
        body: '',
        headRefName: 'x',
        files: [{ path: 'src/a.ts' }],
      })),
    );

  it('B-516-T04: more than 50 open PRs are all read, and exactly 200 are not called cut', async () => {
    for (const total of [51, 200]) {
      const { sources, unread } = await new ShippedReader(openPrs(total)).readOpen(['alpha']);
      assert.equal(sources.length, total);
      assert.deepEqual(unread, []);
    }
  });

  it('B-516-T04: an open list cut at 200 keeps the PRs it read and says that it is cut', async () => {
    const { sources, unread } = await new ShippedReader(openPrs(201)).readOpen(['alpha']);
    assert.equal(sources.length, 200);
    assert.equal(sources[0]!.ref, 'PR #201');
    assert.deepEqual(
      unread.map((u) => [u.repo, u.cut]),
      [['alpha', 200]],
    );
    assert.match(unread[0]!.why, /cut at 200/);
  });

  it('B-516-T04: the merged list, which always has more, still reads the newest 50 and is no cut', async () => {
    const { sources, unread } = await new ShippedReader(openPrs(300)).read(['alpha']);
    assert.equal(sources.length, 50);
    assert.deepEqual(unread, []);
  });

  it('B-516-T06: the files are read in the one call for the list, never one call per PR', async () => {
    const calls: string[][] = [];
    await new ShippedReader(async (args) => {
      calls.push(args);
      return openPrs(30)(args);
    }).readOpen(['alpha']);
    assert.equal(calls.length, 1);
    assert.ok(calls[0]!.some((a) => a.split(',').includes('changedFiles')));
  });

  describe('an open PR of more files than the list gives', () => {
    const first = Array.from({ length: 100 }, (_, i) => `docs/a/${String(i).padStart(3, '0')}.md`);
    const big = { number: 7, title: 'B-900: invented', body: '', headRefName: 'x', changedFiles: 102 };
    const list = JSON.stringify([{ ...big, files: first.map((path) => ({ path })) }]);
    const task = (id: string) => `docs/work/tasks/${id}.json`;

    it('is read whole, page by page: it names the steps in it, and holds no other', async () => {
      const calls: string[][] = [];
      const { sources } = await new ShippedReader(async (args) => {
        calls.push(args);
        return args[0] === 'pr' ? list : [...first, task('B-001-T01'), 'src/a.ts', ''].join('\n');
      }).readOpen(['alpha']);
      assert.equal(calls.length, 2, 'one more call, for that PR only');
      assert.ok(calls[1]!.includes('repos/voidbrain/alpha/pulls/7/files?per_page=100'));
      assert.ok(calls[1]!.includes('--paginate'));
      assert.match(sources[0]!.text, /^B-001-T01$/m);
      assert.equal(filesUnread('alpha:B-001-T02', sources), undefined);
    });

    it('still holds what sorts after the cut when the pages fail, come late, or give fewer files than it changes', async () => {
      const failing: (() => Promise<string>)[] = [
        () => Promise.reject(new Error('invented: 502')),
        () => new Promise(() => {}),
        async () => first.join('\n'),
      ];
      for (const pages of failing) {
        const reader = new ShippedReader((args) => (args[0] === 'pr' ? Promise.resolve(list) : pages()), {
          deadlineMs: 200,
        });
        const { sources, unread } = await reader.readOpen(['alpha']);
        assert.deepEqual(unread, []);
        assert.equal(filesUnread('alpha:B-001-T02', sources)?.ref, 'PR #7');
      }
    });
  });

  it('B-467-T08: a merged PR names a step only by work outside docs/work, not by a records line or "name PR"', async () => {
    const body = [
      'feat(B-001-T01): the built step',
      'docs(B-001-T02): records for the step',
      'records: B-001-T03 done',
      'B-001-T04: name PR #176',
      'docs: the finished steps name PR #235 (B-001-T05)',
    ].join('\n');
    const gh = async () =>
      JSON.stringify([{ number: 235, title: 'Group', body, headRefName: 'x', files: [{ path: 'src/pkg.ts' }] }]);
    const { sources } = await new ShippedReader(gh).read(['alpha']);
    assert.equal(sources.length, 1);
    assert.match(sources[0]!.text, /B-001-T01/);
    for (const id of ['T02', 'T03', 'T04', 'T05']) assert.doesNotMatch(sources[0]!.text, new RegExp(`B-001-${id}`));
  });

  describe('B-467-T08: the two merged PRs of grover that sent F-020-T03 out as a check, as they were', () => {
    const files = [{ path: 'apps/hub/src/a.ts' }, { path: 'docs/work/tasks/F-020-T03.json' }];
    const skipped = {
      number: 176,
      title: 'feat(F-104-T06,F-026-T04,F-023-T01,F-027-T03,F-028-T04,B-025-T01): GRV queue 2026-12-15',
      headRefName: 'queue/grv-2026-12-15',
      body: '| F-104-T06 | implemented | 7fbb7622 |\n| F-020-T03 | skipped | 6924e279 (note) | Needs a bricks proposal first |',
      commits: [
        'F-104-T06: hub alerts and refusals reach the client as codes, worded in Italian',
        'F-020-T03: record why the step waits on a bricks proposal',
        'Name PR #176 in its records; mark F-104-T06 and F-026-T04 implemented',
      ],
      files,
    };
    const named = {
      number: 235,
      title: 'chore: the client moves to Bricks 0.41.0 (F-020-T10)',
      headRefName: 'chore/bricks-0.41',
      body: 'Moves the client. F-020-T03 waits for its number and empty fields.\n\nF-020-T03 now records that the part is published.',
      commits: [
        'chore(F-020-T10): the client moves to @voidbrain/bricks 0.41.0',
        'docs(F-020-T10, F-020-T03): name PR #235',
      ],
      files,
    };
    const read = async (pr: object) =>
      (await new ShippedReader(async () => JSON.stringify([pr])).read(['alpha'])).sources.map((s) => s.text).join('\n');

    it('neither names the step it only recorded; each still names the step it built', async () => {
      for (const [pr, built] of [
        [{ ...skipped, commitCount: 3 }, /F-104-T06/],
        [{ ...named, commitCount: 2 }, /F-020-T10/],
      ] as const) {
        const text = await read(pr);
        assert.doesNotMatch(text, /F-020-T03/);
        assert.match(text, built);
      }
    });
    it('a commit that built the step still makes it a check', async () => {
      const commits = [...named.commits, 'fix(F-020-T03): the fields take numbers'];
      assert.match(await read({ ...named, commits, commitCount: 3 }), /F-020-T03/);
    });
    it('a PR with more commits than are read is read by its body too', async () => {
      assert.match(await read({ ...named, commitCount: 150 }), /F-020-T03/);
    });
    it('the commits come in the one call for the merged list', async () => {
      const calls: string[][] = [];
      await new ShippedReader(async (args) => (calls.push(args), '[]')).read(['alpha']);
      assert.equal(calls.length, 1);
      assert.match(calls[0]!.join(' '), /messageHeadline/);
    });
  });

  it('keeps a failed read for a while, then reads again', async () => {
    let calls = 0;
    let now = 1_000_000;
    const reader = new ShippedReader(
      async () => {
        calls++;
        throw new Error('invented: repository not found');
      },
      { now: () => now },
    );
    const first = await reader.read(['ghost']);
    assert.match(first.unread[0]!.why, /repository not found/);
    const second = await reader.read(['ghost']);
    assert.equal(calls, 1, 'the next freeze waited on GitHub again');
    assert.deepEqual(second.unread, first.unread);
    now += 60 * 60_000;
    await reader.read(['ghost']);
    assert.equal(calls, 2);
  });
});
