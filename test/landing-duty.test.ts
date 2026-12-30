// F-192-T06: NERV runs the lander itself. A round over a fake GitHub (its REST answers), the real Lander with a stub
// tool: what may land lands, what may not says why, a failure goes to one repair and then to the owner, a run without
// an end is stuck, and a landing is proved by its commit. Invented data; nothing is merged.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { after, describe, it } from 'node:test';
import { Lander, type LanderDeps } from '../src/lander.ts';
import { LandingDuty, REVIEW_RULE, RULE_MISSING, type ReviewRule } from '../src/landing-duty.ts';
import { LandingPrs, outsideBacklog } from '../src/landing-prs.ts';
import { landingFindings, LandingRounds, landingText, ROUND_LIMIT_MS } from '../src/landing-rounds.ts';

const dir = mkdtempSync(join(tmpdir(), 'nerv-landing-duty-'));
const path = process.env.PATH;
after(() => {
  process.env.PATH = path;
  rmSync(dir, { recursive: true, force: true });
});
// The lander only looks for a gh on its PATH; the stub tool never runs it.
mkdirSync(join(dir, 'bin'));
for (const name of ['gh', 'gh.cmd']) {
  writeFileSync(join(dir, 'bin', name), '');
  chmodSync(join(dir, 'bin', name), 0o755);
}
process.env.PATH = join(dir, 'bin') + delimiter + path;

const sha = (n: number) => String(n).padStart(40, '0');
const APPROVE = (head: string) => ({
  user: { login: 'voidbrain' },
  author_association: 'OWNER',
  body: `Review verdict: APPROVE\nhead ${head}\n\nInvented.`,
});

interface Pull {
  number: number;
  branch: string;
  head: string;
  by: string;
  from: string;
  base: string;
  draft: boolean;
  mergeable: boolean;
  state: 'open' | 'closed';
  checks: [name: string, status: string, conclusion: string | null][];
  files: { filename: string; previous_filename?: string }[];
  comments: unknown[];
}
const pull = (number: number, more: Partial<Pull> = {}): Pull => ({
  number,
  branch: `coding/job-${number}`,
  head: sha(number),
  by: 'voidbrain',
  from: 'voidbrain/alpha',
  base: 'main',
  draft: false,
  mergeable: true,
  state: 'open',
  checks: [['check', 'completed', 'success']],
  files: [{ filename: 'src/a.ts' }],
  comments: [],
  ...more,
});
const closing = (number: number, more: Partial<Pull> = {}) =>
  pull(number, {
    branch: 'bot/close-steps-2026-12-30',
    files: [{ filename: 'docs/work/tasks/F-001-T01.json' }],
    ...more,
  });

let tools = 0;
function world(pulls: Pull[], options: { rule?: ReviewRule | null; lander?: Partial<LanderDeps> } = {}) {
  const db = new DatabaseSync(':memory:');
  const said: string[] = [];
  const repairs: string[] = [];
  const asked: string[] = [];
  const now = {
    down: false,
    main: new Set<string>(),
    merges: new Set<number>(),
    repairs: true,
    tool: 'process.exit(0);',
  };
  const raw = (p: Pull) => ({
    number: p.number,
    title: 'Invented',
    state: p.state,
    draft: p.draft,
    user: { login: p.by },
    updated_at: '2026-12-30T00:00:00Z',
    mergeable: p.mergeable,
    mergeable_state: p.mergeable ? 'clean' : 'dirty',
    changed_files: p.files.length,
    head: { sha: p.head, ref: p.branch, repo: { full_name: p.from, owner: { login: p.from.split('/')[0] } } },
    base: { ref: p.base },
  });
  const gh = async (args: string[]): Promise<string> => {
    asked.push(args.join(' '));
    assert.equal(args[0], 'api');
    assert.ok(!args.includes('-X'), 'the role itself writes nothing on GitHub');
    if (now.down) throw Object.assign(new Error('no'), { stderr: 'error connecting to api.github.com' });
    const at = args[1]!.replace('repos/voidbrain/alpha/', '').split('?')[0]!;
    if (at === 'pulls') return JSON.stringify(pulls.filter((p) => p.state === 'open').map(raw));
    const compare = /^compare\/([0-9a-f]{40})\.\.\.main$/.exec(at);
    if (compare) return now.main.has(compare[1]!) ? 'ahead\n' : 'diverged\n';
    const [, kind, key, what] = /^(\w+)\/(\w+)(?:\/([\w-]+))?$/.exec(at)!;
    const p = pulls.find((x) => (kind === 'commits' ? x.head === key : x.number === Number(key)))!;
    if (kind === 'pulls' && !what) return JSON.stringify(raw(p));
    if (what === 'files') return JSON.stringify(p.files);
    if (what === 'comments') return JSON.stringify(p.comments);
    if (what === 'reviews') return '[]';
    if (what === 'status') return JSON.stringify({ statuses: [] });
    if (what === 'check-runs')
      return JSON.stringify({
        check_runs: p.checks.map(([name, status, conclusion]) => ({ name, status, conclusion })),
      });
    throw new Error(`fake gh: ${at}`);
  };
  const prs = new LandingPrs(gh);
  const tool = join(dir, `tool-${++tools}.mjs`);
  const row = (p: Pull) => ({
    state: p.state === 'open' ? 'OPEN' : 'MERGED',
    isDraft: p.draft,
    isCrossRepository: false,
    mergeable: 'MERGEABLE',
    mergeStateStatus: 'CLEAN',
    headRefOid: p.head,
    baseRefName: p.base,
    headRefName: p.branch,
    statusCheckRollup: [{ name: 'check', status: 'COMPLETED', conclusion: 'SUCCESS' }],
    ...(p.state === 'open' ? {} : { mergeCommit: { oid: sha(900 + p.number) } }),
  });
  const deps: LanderDeps = {
    db,
    checkout: () => dir,
    notify: (m) => said.push(m),
    // read once the lander has ended: what it merged is merged then
    readPr: (_repo, n) => {
      const p = pulls.find((x) => x.number === n)!;
      if (now.merges.has(n)) p.state = 'closed';
      return row(p);
    },
    readVerdict: async (_repo, n) => {
      const body = (pulls.find((p) => p.number === n)!.comments.at(-1) as { body?: string } | undefined)?.body ?? '';
      const m = /^Review verdict: (APPROVE|CHANGES)\nhead (\w+)/.exec(body);
      return m && { verdict: m[1] as 'APPROVE' | 'CHANGES', head: m[2]! };
    },
    autoRefusal: (repo, n, head, by) => duty.refusal({ repo, base: 'main' }, n, head, by === 'closing'),
    tool,
    ...options.lander,
  };
  const lander = new Lander(deps);
  const rounds = new LandingRounds(db);
  const duty: LandingDuty = new LandingDuty({
    lander,
    rounds,
    prs,
    rule: options.rule === undefined ? REVIEW_RULE : options.rule,
    listed: async () => [],
    outside: () => null,
    viewer: async () => 'voidbrain',
    flakes: [{ record: 'B-001', check: 'windows' }],
    aggregates: [],
    rerun: async (t) => {
      repairs.push(`rerun #${t.pr}`);
      return repairs.filter((r) => r === `rerun #${t.pr}`).length === 1 ? 'B-001' : null;
    },
    repair: (job) => {
      if (now.repairs) repairs.push(job);
      return now.repairs;
    },
    tell: (m) => said.push(m),
  });
  /** One round and the lander run it starts; the stub tool merges nothing, `merges` is what GitHub then says. */
  const round = async (merges: number[] = []) => {
    writeFileSync(tool, now.tool);
    now.merges = new Set(merges);
    await duty.round({ repo: 'alpha', base: 'main' }, []);
    await lander.settled('alpha');
  };
  const words = () => Object.fromEntries(rounds.view()[0]!.prs.map((w) => [w.pr, w.why]));
  const landed = () => lander.rows().map((r) => [r.pr, r.state, r.asked_by]);
  return { db, lander, rounds, round, words, landed, said, repairs, asked, now, pulls, deps };
}

describe('F-192-T06 what lands by itself', () => {
  it('a derived closing lands with no review, and its commit on main is the proof', async () => {
    const w = world([
      closing(1),
      closing(2, { branch: 'sweep/0a1b2c3d', files: [{ filename: 'docs/archive/2026.md' }] }),
    ]);
    await w.round([1, 2]);
    assert.deepEqual(w.landed(), [
      [1, 'merged', 'closing'],
      [2, 'merged', 'closing'],
    ]);
    // The lander said so; main does not hold the commit: this is no landing.
    await w.round();
    assert.deepEqual(w.rounds.view()[0]!.unproved, [2, 1]);
    assert.match(
      landingFindings(w.rounds.view()[0])
        .map((f) => f.what)
        .join(),
      /#1 was said to have landed/,
    );
    w.now.main.add(sha(901)).add(sha(902));
    await w.round();
    const view = w.rounds.view()[0]!;
    assert.deepEqual(view.unproved, []);
    assert.deepEqual(
      view.landed.map((l) => [l.pr, l.commit, l.proved]),
      [
        [2, sha(902), true],
        [1, sha(901), true],
      ],
    );
    assert.deepEqual(landingFindings(view), []);
  });

  it('a closing that touches anything else, or whose review asks for changes, does not', async () => {
    const w = world([
      closing(1, { files: [{ filename: 'docs/work/a.json' }, { filename: 'src/a.ts' }] }),
      closing(2, { files: [{ filename: 'docs/work/a.ts', previous_filename: 'src/a.ts' }] }),
      closing(3, { by: 'somebody' }),
      closing(4, { from: 'somebody/alpha' }),
    ]);
    await w.round();
    assert.deepEqual(w.landed(), []);
    assert.deepEqual(w.words(), {
      1: 'it changes src/a.ts, which is not the backlog',
      2: 'it changes src/a.ts, which is not the backlog',
      3: 'not ours: somebody opened it',
      4: 'not ours: it comes from another copy of the project',
    });
    assert.equal(outsideBacklog([{ filename: 'docs/work/../../src/a.ts' }]), 'docs/work/../../src/a.ts');
    assert.equal(outsideBacklog([{ filename: 'docs/works/a' }]), 'docs/works/a');
  });

  it('a closing that changed after it was asked for is refused just before it lands', async () => {
    const w = world([closing(1)]);
    const inner = w.deps.readVerdict!;
    w.deps.readVerdict = async (repo, n) => {
      w.pulls[0]!.files = [{ filename: 'AGENTS.md' }];
      return inner(repo, n);
    };
    await w.round();
    assert.deepEqual(w.landed(), [[1, 'not-ready', 'closing']]);
    assert.match(w.lander.rows()[0]!.reason!, /changes AGENTS\.md/);
  });

  it('each other pull request says in words why it waits; without the review rule a green one says that', async () => {
    const w = world([
      pull(1, { comments: [APPROVE(sha(1))] }),
      pull(2, { draft: true }),
      pull(3, { checks: [['build', 'completed', 'failure']] }),
      pull(4, { mergeable: false }),
      pull(5, { checks: [['build', 'in_progress', null]] }),
      pull(6, { by: 'dependabot[bot]' }),
      pull(7, { base: 'feature/x' }),
      pull(8, { branch: 'train/1-2' }),
      pull(9, { checks: [] }),
      pull(10, {
        checks: [
          ['lint', 'completed', 'success'],
          ['build', 'queued', null],
        ],
      }),
    ]);
    await w.round();
    assert.equal(REVIEW_RULE, null);
    assert.deepEqual(w.words(), {
      1: RULE_MISSING,
      2: 'it is a draft',
      3: 'a check is red: build',
      4: 'it conflicts with main',
      5: 'its checks still run',
      6: 'not ours: dependabot[bot] opened it',
      7: 'it goes to feature/x, not to main',
      8: 'it is a train that a lander is landing',
      9: 'no check has run on it yet',
      10: 'it waits for GitHub’s runners',
    });
    assert.deepEqual([w.landed(), w.repairs], [[], []], 'what the role does not answer for is left alone');
    const calls = w.asked.length;
    await w.round();
    assert.equal(w.asked.length - calls, 1, 'unchanged pull requests are not read again at once');
  });

  it('with the review rule, ours land together when it lets them through and an approval names their head', async () => {
    const rule: ReviewRule = (_repo, row) => (row.number === 2 ? 'nobody has read it' : null);
    const w = world([pull(1, { comments: [APPROVE(sha(1))] }), pull(2), pull(3, { comments: [APPROVE(sha(3))] })], {
      rule,
    });
    await w.round([1, 3]);
    assert.deepEqual(w.landed(), [
      [1, 'merged', 'auto'],
      [3, 'merged', 'auto'],
    ]);
    assert.equal(w.words()[2], 'nobody has read it');
  });

  it('one that may land and has not for an hour is a finding, since it was ready', () => {
    const { rounds } = world([]);
    const at = (minutes: number) => new Date(Date.UTC(2026, 11, 30, 1, minutes));
    const end = (lands: boolean, minutes: number) =>
      rounds.end('alpha', { prs: [{ pr: 1, lands, why: 'x' }] }, at(minutes));
    const said = (minutes: number) => landingFindings(rounds.view(at(minutes))[0], at(minutes));
    rounds.begin('alpha', at(0));
    end(false, 0);
    end(true, 10);
    end(true, 60);
    assert.deepEqual(said(65), []);
    assert.deepEqual(
      said(75).map((f) => [f.subject, f.since]),
      [['ready #1', at(10).toISOString()]],
    );
  });

  it('GitHub not answering is written as not read, and the words of the last round stay', async () => {
    const w = world([pull(2, { draft: true })]);
    await w.round();
    w.now.down = true;
    await w.round();
    const view = w.rounds.view()[0]!;
    assert.equal(view.state, 'unread');
    assert.match(view.why!, /no network/);
    assert.equal(view.prs.length, 1);
  });
});

describe('F-192-T06 a failure goes to one repair, then to the owner', () => {
  const rule: ReviewRule = () => null;
  const red = (n: number) => pull(n, { checks: [['build', 'completed', 'failure']] });

  it('one repair for its coding job, never a second; the owner is told once', async () => {
    const w = world([red(1)], { rule });
    for (let i = 0; i < 3; i++) await w.round();
    assert.deepEqual(w.repairs, ['job-1']);
    assert.match(w.words()[1]!, /check failed: build; its one repair is asked for/);
    w.pulls[0]!.head = sha(11);
    for (let i = 0; i < 3; i++) await w.round();
    w.pulls[0]!.head = sha(12);
    await w.round();
    assert.deepEqual(w.repairs, ['job-1']);
    assert.deepEqual(w.said, ['alpha#1 does not land and is on your list: check failed: build.']);
    assert.deepEqual(
      w.rounds.view()[0]!.owner.map((o) => o.pr),
      [1],
    );
    w.pulls[0]!.state = 'closed';
    await w.round();
    assert.deepEqual(w.rounds.view()[0]!.owner, []);
  });

  it('with no coding job to ask, or a refused card, whoever opened it has a day; what is not ours is left alone', async () => {
    const w = world([pull(1, { branch: 'feat/x', mergeable: false }), red(2), { ...red(3), by: 'dependabot[bot]' }], {
      rule,
    });
    w.now.repairs = false;
    await w.round();
    w.pulls[0]!.head = sha(11);
    await w.round();
    assert.deepEqual(w.words(), {
      1: 'it conflicts with main; whoever opened it has a day to repair it',
      2: 'check failed: build; whoever opened it has a day to repair it',
      3: 'not ours: dependabot[bot] opened it',
    });
    assert.deepEqual(w.said, []);
    w.db.exec("UPDATE landing_repairs SET asked='2026-12-01T00:00:00.000Z'");
    for (let i = 0; i < 2; i++) await w.round();
    assert.deepEqual(w.said, [
      'alpha#1 does not land and is on your list: it conflicts with main.',
      'alpha#2 does not land and is on your list: check failed: build.',
    ]);
  });

  it('a repair that takes over a day is the owner’s', () => {
    const { rounds } = world([]);
    const at = (h: number) => new Date(Date.UTC(2026, 11, 30, h));
    const back = (h: number) => rounds.sendBack('alpha', 1, sha(1), 'red', () => true, at(h));
    assert.deepEqual(
      [back(0), back(23), back(25), back(26)],
      [
        { to: 'job', fresh: true },
        { to: 'job', fresh: false },
        { to: 'owner', fresh: true },
        { to: 'owner', fresh: false },
      ],
    );
  });

  it('a check known to be unsteady runs once more first', async () => {
    const w = world([pull(1, { checks: [['windows', 'completed', 'failure']] })], { rule });
    await w.round();
    assert.deepEqual(w.repairs, ['rerun #1']);
    assert.equal(w.words()[1], 'a check known to be unsteady runs once more');
    await w.round();
    assert.deepEqual(w.repairs, ['rerun #1', 'rerun #1', 'job-1']);
  });
});

describe('F-192-T06 a run that did not end is stuck, never done', () => {
  it('a round that began and has no end inside its limit', () => {
    const { rounds } = world([]);
    const start = new Date('2026-12-30T01:00:00.000Z');
    const after = (ms: number) => rounds.view(new Date(start.getTime() + ms))[0]!;
    rounds.begin('alpha', start);
    assert.equal(after(ROUND_LIMIT_MS - 1).state, 'running');
    assert.equal(after(ROUND_LIMIT_MS + 1).state, 'stuck');
    assert.match(landingFindings(after(ROUND_LIMIT_MS + 1))[0]!.what, /did not end/);
    assert.match(landingText([after(ROUND_LIMIT_MS + 1)]), /^alpha: stuck/);
    rounds.end('alpha', { prs: [] }, start);
    assert.equal(after(1).state, 'done');
    assert.equal(after(2 * 3_600_000).state, 'late');
  });

  it(
    'a lander left by an earlier NERV holds its project; past its limit only that very process is stopped',
    { skip: process.platform === 'win32' },
    async () => {
      const w = world([closing(1)], {
        lander: { retryMs: 50, readVerdict: undefined } as unknown as Partial<LanderDeps>,
      });
      const tool = w.deps.tool!;
      writeFileSync(tool, "console.log('ready'); setInterval(() => {}, 1000);");
      const old = spawn(process.execPath, [tool], { stdio: ['ignore', 'pipe', 'ignore'] });
      const other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
      try {
        await new Promise((ready) => old.stdout.once('data', ready));
        const { execFileSync } = await import('node:child_process');
        const born = (pid: number) =>
          execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], {
            encoding: 'utf8',
            env: { ...process.env, LC_ALL: 'C' },
          }).trim();
        const run = (pid: number, limitMs: number) =>
          w.rounds.runBegan('alpha', { pid, born: born(pid), prs: [9], limitMs });
        run(old.pid!, 60_000);
        writeFileSync(tool, 'process.exit(0);');
        w.lander.request({ repo: 'alpha', pr: 1, head: sha(1) }, 'one', 'closing');
        await w.lander.settled('alpha');
        assert.equal(w.lander.rows()[0]!.state, 'waiting', 'one lander for each project');
        assert.equal(old.signalCode, null, 'inside its limit it goes on');
        w.now.merges.add(1);
        const ended = new Promise((done) => old.once('exit', (_code, signal) => done(signal)));
        run(old.pid!, 0);
        assert.equal(await ended, 'SIGTERM');
        for (let i = 0; i < 200 && w.lander.rows()[0]!.state !== 'merged'; i++)
          await new Promise((r) => setTimeout(r, 25));
        assert.equal(w.lander.rows()[0]!.state, 'merged', 'the next one starts');
        run(other.pid!, 0);
        w.lander.resume();
        assert.deepEqual(w.rounds.openRuns(), [], 'a number that now is another program: the run had ended');
        assert.equal(other.signalCode, null);
      } finally {
        w.lander.stop();
        old.kill('SIGKILL');
        other.kill('SIGKILL');
      }
    },
  );
});
