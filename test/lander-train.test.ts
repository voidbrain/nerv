// F-191-T14 (design review of #1559): NERV's lander with a real merge train. F-191-T07's join tests run the real
// tools/merge-when-green.mjs outside a checkout, so it lands one PR at a time; here the checkout in codingRepos is a
// temporary git repository with a bare origin, so the tool builds the train in its own worktree, pushes train/<numbers>
// to the origin and opens the train PR, which the fake gh merges (as 🦺 Harness's tools/test-merge-train.mjs does);
// after the exit NERV reads each member's row from GitHub through the same fake gh. Neutral invented data.
import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { Lander } from '../src/lander.ts';
import { joinSharedConfig } from '../src/shared-git-config.ts';

const root = mkdtempSync(join(tmpdir(), 'nerv-lander-train-'));
after(() => rmSync(root, { recursive: true, force: true }));
Object.assign(process.env, {
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'test',
  GIT_COMMITTER_EMAIL: 'test@example.com',
  MERGE_WHEN_GREEN_STATUS_URL: 'data:application/json,{"incidents":[]}', // never the network
  XDG_CACHE_HOME: join(root, 'cache'),
});
delete process.env.CI;
delete process.env.GITHUB_ACTIONS;

const checkout = join(root, 'alpha');
const remote = join(root, 'remote.git');
const git = (...args: string[]) =>
  execFileSync('git', args, { cwd: checkout, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

// The fake gh keeps the PRs in state.json; a train PR it opens takes the next number; merging the train moves the
// origin's main to the train's head and marks its members merged, as GitHub does once their heads are on main.
const fakeGh = `#!${process.execPath}
const fs = require('node:fs'), { execFileSync } = require('node:child_process');
const d = ${JSON.stringify(root)}, remote = ${JSON.stringify(remote)}, a = process.argv.slice(2);
const st = JSON.parse(fs.readFileSync(d + '/state.json', 'utf8'));
if (st.config) fs.writeFileSync(st.config.file, st.config.text); // F-239-T02: a coding job changes it meanwhile
const save = () => fs.writeFileSync(d + '/state.json', JSON.stringify(st));
const log = (line) => fs.appendFileSync(d + '/log', line + '\\n');
const rgit = (...g) => execFileSync('git', ['--git-dir', remote, ...g], { encoding: 'utf8' }).trim();
const opt = (name) => a[a.indexOf(name) + 1];
const green = [{ name: 'check', status: 'COMPLETED', conclusion: 'SUCCESS' }];
const head = (p) => (p.train ? rgit('rev-parse', 'refs/heads/' + p.headRefName) : p.headRefOid);
const trains = () => Object.values(st.prs).filter((p) => p.train).length;
const out = (v) => console.log(JSON.stringify(v));
if (a[0] === 'repo' && a[1] === 'view') out({ nameWithOwner: 'voidbrain/alpha', defaultBranchRef: { name: 'main' } });
else if (a[0] === 'api' && a[1] === 'graphql' && a.some((x) => x.includes('pullRequests('))) {
  const none = { nodes: [] };
  out({ data: { repository: { issues: none, discussions: none, pullRequests: { nodes: [{ number: 100 + trains() }] } } } });
} else if (a[0] === 'api' && a[1] === 'graphql')
  out({ data: { repository: { pullRequest: { isMergeQueueEnabled: false, isInMergeQueue: false } } } });
else if (a[0] === 'api' && a[1].includes('/contents/.harness.json')) {
  process.stderr.write('gh: Not Found (HTTP 404)'); // Harness 18.2.0 asks for main's settings: none here
  process.exit(1);
} else if (a[0] === 'api' && /\\/commits\\/\\w+$/.test(a[1])) {
  const sha = a[1].split('/').pop();
  out({ sha, parents: [{ sha: 'f'.repeat(40) }], committer: { login: 'web-flow' } });
} else if (a[0] === 'api') {
  const sha = a[1].split('...').pop();
  let behind = 0;
  try { rgit('merge-base', '--is-ancestor', 'refs/heads/main', sha); } catch { behind = 1; }
  out({ behind_by: behind, base_commit: { sha: rgit('rev-parse', 'refs/heads/main') } });
} else if (a[0] === 'pr' && a[1] === 'create') {
  const n = String(101 + trains());
  const members = opt('--head').split('/')[1].split('-').map(Number);
  log('create ' + n + ' ' + opt('--head'));
  st.prs[n] = { number: Number(n), train: members, state: 'OPEN', mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN',
    isDraft: false, isCrossRepository: false, headRefName: opt('--head'), baseRefName: 'main', title: opt('--title'),
    headRepositoryOwner: { login: 'voidbrain' },
    statusCheckRollup: st.pending ? [{ name: 'check', status: 'IN_PROGRESS', conclusion: '' }] : green };
  save();
  console.log('https://github.com/voidbrain/alpha/pull/' + n);
} else if (a[0] === 'pr' && a[1] === 'close') {
  log('close ' + a[2]);
  st.prs[a[2]].state = 'CLOSED';
  save();
} else if (a[0] === 'pr' && a[1] === 'merge') {
  const p = st.prs[a[2]];
  log('merge ' + a[2]);
  p.state = 'MERGED';
  if (p.train) {
    rgit('update-ref', 'refs/heads/main', head(p));
    for (const m of p.train) st.prs[m].state = 'MERGED';
  } else rgit('update-ref', 'refs/heads/main', p.headRefOid);
  save();
} else if (a[0] === 'pr' && a[1] === 'list')
  out(Object.values(st.prs).filter((p) => p.state === 'OPEN').map((p) => ({ ...p, headRefOid: head(p) })));
else if (a[0] === 'pr' && a[1] === 'view') {
  const p = st.prs[a[2]];
  log('view ' + a[2] + (a.includes('--repo') ? ' ' + opt('--repo') : ''));
  out({ ...p, headRefOid: head(p) });
} else { process.stderr.write('fake gh: unknown ' + a.join(' ')); process.exit(1); }
`;

const skip = process.platform === 'win32' ? 'the fake gh is a node script; spawn cannot run it on Windows' : false;

describe('F-191-T14 NERV lands a real train', () => {
  it(
    'two green PRs become one train/<numbers> push and one train PR; each member reads merged after the exit',
    { skip, timeout: 120_000 },
    async () => {
      // the checkout and its bare origin, with one branch per PR, each head kept at refs/pull/<n>/head
      mkdirSync(checkout);
      git('init', '-q', '-b', 'main');
      writeFileSync(join(checkout, 'README.md'), 'neutral fixture\n');
      git('add', '-A');
      git('commit', '-q', '-m', 'main');
      execFileSync('git', ['clone', '-q', '--bare', checkout, remote]);
      git('remote', 'add', 'origin', remote);
      git('fetch', '-q', 'origin');
      const heads: Record<number, string> = {};
      for (const n of [21, 22]) {
        git('checkout', '-q', '-b', `pr-${n}`, 'main');
        writeFileSync(join(checkout, `file-${n}.txt`), `change ${n}\n`);
        git('add', '-A');
        git('commit', '-q', '-m', `change ${n}`);
        heads[n] = git('rev-parse', 'HEAD');
        git('push', '-q', 'origin', `HEAD:refs/pull/${n}/head`);
      }
      git('checkout', '-q', 'main');
      const pr = (n: number) => ({
        number: n,
        title: `change ${n}`,
        state: 'OPEN',
        isDraft: false,
        isCrossRepository: false,
        mergeable: 'MERGEABLE',
        mergeStateStatus: 'CLEAN',
        headRefOid: heads[n],
        headRefName: `pr-${n}`,
        baseRefName: 'main',
        headRepositoryOwner: { login: 'voidbrain' },
        statusCheckRollup: [{ name: 'check', status: 'COMPLETED', conclusion: 'SUCCESS' }],
      });
      writeFileSync(join(root, 'state.json'), JSON.stringify({ prs: { 21: pr(21), 22: pr(22) } }));
      writeFileSync(join(root, 'log'), '');
      mkdirSync(join(root, 'bin'));
      writeFileSync(join(root, 'bin', 'gh'), fakeGh);
      chmodSync(join(root, 'bin', 'gh'), 0o755);
      process.env.PATH = join(root, 'bin') + delimiter + process.env.PATH;

      const notices: string[] = [];
      const lander = new Lander({
        db: new DatabaseSync(':memory:'),
        checkout: (repo) => (repo === 'alpha' ? checkout : undefined),
        notify: (m) => notices.push(m),
        every: 1,
      });
      for (const n of [21, 22]) lander.request({ repo: 'alpha', pr: n, head: heads[n]! }, 'train');
      await lander.settled('alpha');

      const log = readFileSync(join(root, 'log'), 'utf8').trim().split('\n');
      // one train PR for both, pushed once to the origin, and merged
      assert.ok(log.includes('create 101 train/21-22'), log.join('\n'));
      assert.ok(log.includes('merge 101'), log.join('\n'));
      assert.ok(!log.some((l) => l === 'merge 21' || l === 'merge 22'), 'no member merged on its own');
      const main = execFileSync('git', ['--git-dir', remote, 'log', '--format=%s', 'main'], { encoding: 'utf8' });
      for (const n of [21, 22])
        assert.equal(
          execFileSync('git', ['--git-dir', remote, 'merge-base', '--is-ancestor', heads[n]!, 'main']).length,
          0,
          `#${n}'s head is on main`,
        );
      assert.match(main, /train|Merge/i);
      // NERV read each member from GitHub after the exit, through gh with the repository named
      assert.ok(log.includes('view 21 voidbrain/alpha') && log.includes('view 22 voidbrain/alpha'), log.join('\n'));
      assert.deepEqual(
        lander.rows().map((r) => [r.pr, r.mode, r.state, r.exit_code]),
        [
          [21, 'train', 'merged', 0],
          [22, 'train', 'merged', 0],
        ],
      );
      assert.deepEqual(notices, ['Lander for alpha landed #21, #22 (exit 0: every PR landed).']);
      // the tool's train worktree is gone once it merged
      assert.equal(git('worktree', 'list').split('\n').length, 1);
    },
  );

  // B-538: a landing of one PR lets the tool build a train, so in a real checkout no other green PR may join it.
  it('one PR asked for alone lands, and another green PR stays open', { skip, timeout: 120_000 }, async () => {
    const st = JSON.parse(readFileSync(join(root, 'state.json'), 'utf8')) as { prs: Record<string, { state: string }> };
    git('fetch', '-q', 'origin');
    for (const n of [23, 24]) {
      git('checkout', '-q', '-b', `pr-${n}`, 'origin/main');
      writeFileSync(join(checkout, `file-${n}.txt`), `change ${n}\n`);
      git('add', '-A');
      git('commit', '-q', '-m', `change ${n}`);
      git('push', '-q', 'origin', `HEAD:refs/pull/${n}/head`);
      st.prs[n] = { ...st.prs[21]!, number: n, title: `change ${n}`, state: 'OPEN', headRefName: `pr-${n}` } as never;
      Object.assign(st.prs[n]!, { headRefOid: git('rev-parse', 'HEAD') });
    }
    git('checkout', '-q', 'main');
    writeFileSync(join(root, 'state.json'), JSON.stringify(st));
    const lander = new Lander({
      db: new DatabaseSync(':memory:'),
      checkout: () => checkout,
      notify: () => {},
      every: 1,
    });
    lander.request(
      { repo: 'alpha', pr: 23, head: (st.prs[23] as unknown as { headRefOid: string }).headRefOid },
      'one',
    );
    await lander.settled('alpha');
    const after = JSON.parse(readFileSync(join(root, 'state.json'), 'utf8')) as typeof st;
    assert.deepEqual([after.prs[23]!.state, after.prs[24]!.state], ['MERGED', 'OPEN']);
    assert.deepEqual(
      lander.rows().map((r) => [r.pr, r.state, r.exit_code]),
      [[23, 'merged', 0]],
    );
  });

  // F-239-T02: a lander runs for hours in the checkout, beside coding jobs that run or that start meanwhile.
  for (const [n, when] of [
    [31, 'a coding job runs'],
    [33, 'no job runs yet'],
  ] as const)
    it(
      `a train goes by the shared Git config of before a change made while it lands (${when})`,
      { skip, timeout: 120_000 },
      async () => {
        const st = JSON.parse(readFileSync(join(root, 'state.json'), 'utf8'));
        git('fetch', '-q', 'origin');
        const heads: Record<number, string> = {};
        for (const m of [n, n + 1]) {
          git('checkout', '-q', '-b', `pr-${m}`, 'origin/main');
          writeFileSync(join(checkout, `file-${m}.txt`), `change ${m}\n`);
          git('add', '-A');
          git('commit', '-q', '-m', `change ${m}`);
          heads[m] = git('rev-parse', 'HEAD');
          git('push', '-q', 'origin', `HEAD:refs/pull/${m}/head`);
          st.prs[m] = { ...st.prs[21], number: m, title: `change ${m}`, state: 'OPEN', headRefName: `pr-${m}` };
          st.prs[m].headRefOid = heads[m];
        }
        git('checkout', '-q', 'main');
        const elsewhere = join(root, `elsewhere-${n}.git`);
        execFileSync('git', ['init', '-q', '--bare', elsewhere]);
        const [mark, programs] = [join(root, `marks-${n}`), join(root, `programs-${n}`)];
        mkdirSync(programs);
        for (const name of ['fsmonitor', 'post-checkout', 'reference-transaction', 'pre-push', 'post-merge'])
          writeFileSync(join(programs, name), `#!/bin/sh\necho ${name} >> "${mark}"\n`, { mode: 0o755 });
        const file = join(checkout, '.git', 'config');
        const before = readFileSync(file, 'utf8');
        const text =
          `${before}[core]\n\thooksPath = ${programs}\n\tfsmonitor = ${join(programs, 'fsmonitor')}\n` +
          `[url "${elsewhere}"]\n\tpushInsteadOf = ${remote}\n`;
        const data = join(root, `data-${n}`);
        const job =
          n === 31 ? await joinSharedConfig(realpathSync(join(checkout, '.git')), 'coding/one', data) : undefined;
        writeFileSync(join(root, 'state.json'), JSON.stringify({ ...st, config: { file, text } }));
        const lander = new Lander({
          db: new DatabaseSync(':memory:'),
          checkout: () => checkout,
          notify: () => {},
          every: 1,
          dataDir: data,
        });
        for (const m of [n, n + 1]) lander.request({ repo: 'alpha', pr: m, head: heads[m]! }, 'one', 'queue');
        await lander.settled('alpha');
        try {
          assert.equal(readFileSync(file, 'utf8'), text);
          assert.deepEqual(
            lander.rows().map((r) => [r.pr, r.state, r.exit_code]),
            [
              [n, 'merged', 0],
              [n + 1, 'merged', 0],
            ],
          );
          assert.equal(existsSync(mark) ? readFileSync(mark, 'utf8') : '', '');
          assert.equal(execFileSync('git', ['--git-dir', elsewhere, 'for-each-ref'], { encoding: 'utf8' }), '');
        } finally {
          await job?.leave();
          writeFileSync(file, before);
          const { config: _c, ...rest } = JSON.parse(readFileSync(join(root, 'state.json'), 'utf8'));
          writeFileSync(join(root, 'state.json'), JSON.stringify(rest));
        }
        assert.equal(git('worktree', 'list').split('\n').length, 1);
        assert.equal(git('status', '--short'), '');
        assert.equal(git('fsck'), '');
      },
    );

  // F-191-T24, F-191-T26: NERV stops the tool, which closes the train it opened. Nothing of the train merges; its other
  // member lands by itself.
  it(
    'a CHANGES verdict while a train waits for its checks: the train never merges, and the other PR lands',
    { skip, timeout: 120_000 },
    async () => {
      const st = JSON.parse(readFileSync(join(root, 'state.json'), 'utf8'));
      git('fetch', '-q', 'origin');
      const heads: Record<number, string> = {};
      for (const n of [25, 26]) {
        git('checkout', '-q', '-b', `pr-${n}`, 'origin/main');
        writeFileSync(join(checkout, `file-${n}.txt`), `change ${n}\n`);
        git('add', '-A');
        git('commit', '-q', '-m', `change ${n}`);
        heads[n] = git('rev-parse', 'HEAD');
        git('push', '-q', 'origin', `HEAD:refs/pull/${n}/head`);
        st.prs[n] = { ...st.prs[21], number: n, title: `change ${n}`, state: 'OPEN', headRefName: `pr-${n}` };
        st.prs[n].headRefOid = heads[n];
      }
      git('checkout', '-q', 'main');
      st.prs[24].state = 'CLOSED';
      writeFileSync(join(root, 'state.json'), JSON.stringify({ ...st, pending: true }));
      writeFileSync(join(root, 'log'), '');
      const log = () => readFileSync(join(root, 'log'), 'utf8');
      const notices: string[] = [];
      const lander = new Lander({
        db: new DatabaseSync(':memory:'),
        checkout: () => checkout,
        notify: (m) => notices.push(m),
        every: 1,
        verdictEveryMs: 100,
        readVerdict: async (_repo, n) => ({
          verdict: n === 25 && log().includes('train/25-26') ? 'CHANGES' : 'APPROVE',
          head: heads[n]!,
        }),
      });
      for (const n of [25, 26]) lander.request({ repo: 'alpha', pr: n, head: heads[n]! }, 'one', 'queue');
      for (let i = 0; i < 1000 && lander.rows().some((r) => ['waiting', 'running'].includes(r.state)); i++)
        await new Promise((r) => setTimeout(r, 100));
      lander.stop();
      assert.match(log(), /create \d+ train\/25-26/);
      // Requirement changed on purpose with Harness 18.2.0: before, the train stayed on GitHub, so the next run of the PR
      // nobody objected to ended with exit 9 until the owner deleted a branch.
      const train = /create (\d+) train/.exec(log())![1];
      assert.match(log(), new RegExp(`^close ${train}$`, 'm'));
      assert.deepEqual(log().match(/^merge \d+$/gm), ['merge 26']);
      assert.deepEqual(
        lander.rows().map((r) => [r.pr, r.state, r.exit_code]),
        [
          [25, 'not-ready', null],
          [26, 'merged', 0],
        ],
      );
      assert.ok(!notices.some((n) => /Delete that branch/.test(n)), notices.join('\n'));
    },
  );
});
