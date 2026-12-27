// F-191-T07: NERV's lander. Every lander exit reaches someone: each PR the real tools/merge-when-green.mjs leaves
// unlanded becomes an inbox notice with its failed check and log link, naming the coding job whose branch it
// is or to the owner; a run with nothing landed is said too. The join tests run the real tool with a fake gh on PATH
// (a stub lander would hide the cases that matter). Neutral invented data.
import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { exitWords, jobOfBranch, Lander, landingNotice, runNotice } from '../src/lander.ts';
import { builtinToolDescriptors, builtinTools, toolDocs } from '../src/executors.ts';
import { githubCardText } from '../src/needs-view.ts';

const A = 'a'.repeat(40),
  B = 'b'.repeat(40),
  D = 'd'.repeat(40),
  F = 'f'.repeat(40);
const LOG = 'https://github.com/voidbrain/alpha/actions/runs/5/job/6';
const pr = (n: number, head: string, branch: string, extra: Record<string, unknown>) => ({
  number: n,
  title: `PR ${n}`,
  state: 'OPEN',
  isDraft: false,
  isCrossRepository: false,
  mergeable: 'MERGEABLE',
  mergeStateStatus: 'CLEAN',
  headRefOid: head,
  headRefName: branch,
  baseRefName: 'main',
  headRepositoryOwner: { login: 'voidbrain' },
  statusCheckRollup: [{ name: 'lint', status: 'COMPLETED', conclusion: 'SUCCESS' }],
  ...extra,
});
const FIXTURE = {
  '11': pr(11, A, 'coding/job-1', {
    mergeStateStatus: 'BLOCKED',
    statusCheckRollup: [{ name: 'lint', status: 'COMPLETED', conclusion: 'FAILURE', detailsUrl: LOG }],
  }),
  '12': pr(12, B, 'feat/twelve', { mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY' }),
  '13': pr(13, D, 'feat/thirteen', {}),
  '14': pr(14, F, 'feat/fourteen', {}),
};

// The fake gh keeps the PRs in state.json; `pr merge` marks one merged; anything unknown fails loudly.
const dir = mkdtempSync(join(tmpdir(), 'nerv-lander-'));
const bin = join(dir, 'bin');
const checkout = join(dir, 'alpha');
mkdirSync(bin);
mkdirSync(checkout);
writeFileSync(
  join(bin, 'gh'),
  `#!/usr/bin/env node
const fs = require('node:fs');
const f = ${JSON.stringify(join(dir, 'state.json'))};
const a = process.argv.slice(2), prs = JSON.parse(fs.readFileSync(f, 'utf8'));
const out = (v) => process.stdout.write(JSON.stringify(v));
if (a[0] === 'pr' && a[1] === 'view') {
  const p = prs[a[2]], o = {};
  for (const k of a[a.indexOf('--json') + 1].split(',')) o[k] = p[k];
  out(o);
} else if (a[0] === 'pr' && a[1] === 'list') out(Object.values(prs));
else if (a[0] === 'pr' && a[1] === 'merge') { prs[a[2]].state = 'MERGED'; fs.writeFileSync(f, JSON.stringify(prs)); }
else if (a[0] === 'repo' && a[1] === 'view') out({ nameWithOwner: 'voidbrain/alpha', defaultBranchRef: { name: 'main' } });
else if (a[0] === 'api' && a[1] === 'graphql') out({ data: { repository: { pullRequest: { isMergeQueueEnabled: false, isInMergeQueue: false } } } });
else if (a[0] === 'api' && a[1].includes('/contents/.harness.json')) { process.stderr.write('gh: Not Found (HTTP 404)'); process.exit(1); } // B-538: no planner
else if (a[0] === 'api') out({ behind_by: 0, base_commit: { sha: 'c'.repeat(40) } });
else { process.stderr.write('fake gh: unknown ' + a.join(' ')); process.exit(1); }
`,
);
chmodSync(join(bin, 'gh'), 0o755);
process.env.PATH = bin + delimiter + process.env.PATH;
process.env.XDG_CACHE_HOME = join(dir, 'cache');
after(() => rmSync(dir, { recursive: true, force: true }));

const setup = (prs: string[], tool?: string, more: Partial<ConstructorParameters<typeof Lander>[0]> = {}) => {
  writeFileSync(
    join(dir, 'state.json'),
    JSON.stringify(Object.fromEntries(prs.map((n) => [n, FIXTURE[n as keyof typeof FIXTURE]]))),
  );
  const notices: string[] = [];
  const db = new DatabaseSync(':memory:');
  const lander = new Lander({
    db,
    checkout: (repo) => (repo === 'alpha' ? checkout : undefined),
    notify: (m) => notices.push(m),
    every: 1,
    ...(tool ? { tool } : {}),
    ...more,
  });
  return { db, lander, notices };
};
const heads: Record<string, string> = { '11': A, '12': B, '13': D, '14': F };
const skip = process.platform === 'win32' ? 'the fake gh is a node script; spawn cannot run it on Windows' : false;

describe('every lander exit reaches someone (join with the real merge-when-green)', () => {
  it(
    'one failed and one conflicting PR: each is a notice, the failed one with its check and log link and its job',
    { skip, timeout: 60_000 },
    async () => {
      const { lander, notices } = setup(['11', '12', '13']);
      for (const n of ['11', '12', '13']) lander.request({ repo: 'alpha', pr: Number(n), head: heads[n]! }, 'train');
      await lander.settled('alpha');
      const rows = lander.rows();
      assert.deepEqual(
        rows.map((r) => [r.pr, r.state]),
        [
          [11, 'failed'],
          [12, 'conflict'],
          [13, 'merged'],
        ],
      );
      assert.ok(rows.every((r) => r.exit_code === 2));
      assert.ok(
        notices.includes(`Landing alpha#11 (coding job job-1) did not land: check failed: lint (${LOG}).`),
        notices.join('\n'),
      );
      assert.ok(notices.includes('Landing alpha#12 (no coding job owns it) did not land: conflicts with its base.'));
      assert.ok(
        notices.includes(
          'Lander for alpha landed #13; not landed: #11, #12 (exit 2: a PR conflicts with the default branch).',
        ),
      );
    },
  );

  it('a lander that lands nothing says so, never silent', { skip, timeout: 60_000 }, async () => {
    const { lander, notices } = setup(['11']);
    lander.request({ repo: 'alpha', pr: 11, head: A }, 'one');
    await lander.settled('alpha');
    assert.equal(lander.rows()[0]!.state, 'failed');
    // B-538-T02: one PR that did not land is one message, with its check and log link
    assert.deepEqual(notices, [`Landing alpha#11 (coding job job-1) did not land: check failed: lint (${LOG}).`]);
  });

  it('a new head since the card is named, not landed', { skip, timeout: 60_000 }, async () => {
    const { lander, notices } = setup(['13']);
    lander.request({ repo: 'alpha', pr: 13, head: 'e'.repeat(40) }, 'one');
    await lander.settled('alpha');
    assert.equal(lander.rows()[0]!.state, 'new-head');
    assert.match(notices[0]!, /^Landing alpha#13 \(no coding job owns it\) did not land: a new head \(dddddddd\)/);
  });
});

describe('the landings table and restarts', () => {
  const stub = (code: number, line: string) => {
    const file = join(dir, `stub-${code}.mjs`);
    writeFileSync(file, `console.log(${JSON.stringify(line)}); process.exit(${code});`);
    return file;
  };

  // B-470: the launchd service's PATH has no Homebrew. Each test sets process.env.PATH to a service-like PATH: an empty
  // folder (no gh on any machine), not the fake gh's folder; the lander must find gh in the tool folders it is given.
  const noGh = mkdtempSync(join(tmpdir(), 'nerv-no-gh-'));
  after(() => rmSync(noGh, { recursive: true, force: true }));
  const withServicePath = async (run: () => Promise<void>) => {
    const saved = process.env.PATH;
    process.env.PATH = noGh;
    try {
      await run();
    } finally {
      process.env.PATH = saved;
    }
  };
  // The probe tool runs gh and leaves a mark only when it ran; the PR reads merged only then.
  const ghRan = join(dir, 'gh-ran');
  const probe = () => {
    rmSync(ghRan, { force: true });
    const file = join(dir, 'probe-gh.mjs');
    writeFileSync(
      file,
      `import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
try { execFileSync('gh', ['repo', 'view'], { stdio: 'ignore' }); } catch { process.exit(1); }
writeFileSync(${JSON.stringify(ghRan)}, 'ok');`,
    );
    return file;
  };

  it("finds gh in a known tool folder under the service's PATH", { skip }, () =>
    withServicePath(async () => {
      const { lander } = setup(['13'], probe(), {
        toolDirs: [bin],
        readPr: () => pr(13, D, 'feat/thirteen', { state: existsSync(ghRan) ? 'MERGED' : 'OPEN' }),
      });
      lander.request({ repo: 'alpha', pr: 13, head: D }, 'train');
      await lander.settled('alpha');
      assert.equal(lander.rows()[0]!.state, 'merged');
    }),
  );

  it('a missing gh fails at once with one owner-facing line, never retried', () =>
    withServicePath(async () => {
      const { lander, notices } = setup(['13'], probe(), { toolDirs: [noGh] });
      lander.request({ repo: 'alpha', pr: 13, head: D }, 'train');
      await lander.settled('alpha');
      assert.equal(lander.rows()[0]!.state, 'failed');
      assert.equal(notices.length, 1);
      assert.match(notices[0]!, /^The GitHub CLI \(gh\) is not installed or not found on this Mac/);
      await new Promise((resolve) => setTimeout(resolve, 50));
      assert.equal(lander.rows()[0]!.state, 'failed');
    }));

  it('exit 9 is failed with a notice naming the branch, never retried on its own', async () => {
    const { lander, notices } = setup(['13'], stub(9, 'train/12-13 is on the remote'));
    lander.request({ repo: 'alpha', pr: 13, head: D }, 'train');
    await lander.settled('alpha');
    assert.equal(lander.rows()[0]!.state, 'failed');
    assert.match(
      notices[0]!,
      /exit 9: a train branch of another run is on the remote\): train\/12-13 is on the remote/,
    );
    lander.resume();
    await lander.settled('alpha');
    assert.equal(lander.rows()[0]!.state, 'failed');
  });

  it('exit 10 (another lander holds the repository) keeps the rows waiting and says who holds it', async () => {
    const { lander, notices } = setup(['13'], stub(10, 'another lander (PID 42) is landing #9 for voidbrain/alpha'));
    lander.request({ repo: 'alpha', pr: 13, head: D }, 'train');
    await lander.settled('alpha');
    assert.equal(lander.rows()[0]!.state, 'waiting');
    assert.match(notices[0]!, /^Lander for alpha is waiting: another lander \(PID 42\)/);
    lander.stop();
  });

  it('a restart puts running rows back to waiting and runs them again', async () => {
    const { db, lander } = setup(['13'], stub(0, 'all done'));
    db.prepare(
      "INSERT INTO landings(repo,pr,head,mode,state,requested,updated) VALUES('alpha',13,?,'train','running','t','t')",
    ).run(D);
    lander.resume();
    await lander.settled('alpha');
    assert.equal(lander.rows()[0]!.state, 'not-ready');
  });

  it('a PR already waiting is refused, and so is a repository outside the allowlist', () => {
    const { lander } = setup(['13'], stub(10, 'held'));
    lander.request({ repo: 'alpha', pr: 13, head: D }, 'train');
    assert.throws(() => lander.request({ repo: 'alpha', pr: 13, head: D }, 'one'), /already waiting/);
    assert.throws(() => lander.request({ repo: 'beta', pr: 1, head: D }, 'one'), /coding allowlist/);
    lander.stop();
  });
});

describe('review of #1559: every run settles once, with its real cause', () => {
  const sleeper = () => {
    const file = join(dir, 'stub-sleep.mjs');
    writeFileSync(file, 'console.log("waiting for checks"); setTimeout(() => {}, 60_000);');
    return file;
  };

  it('a lander that cannot start says why, once, and the repository is not tried again on its own', async () => {
    const notices: string[] = [];
    const lander = new Lander({
      db: new DatabaseSync(':memory:'),
      checkout: () => join(dir, 'moved-away'),
      notify: (m) => notices.push(m),
    });
    lander.request({ repo: 'alpha', pr: 13, head: D }, 'one');
    await lander.settled('alpha');
    await new Promise((done) => setTimeout(done, 100));
    assert.equal(notices.length, 1, notices.join('\n'));
    assert.match(notices[0]!, /^Lander for alpha could not start in .*moved-away: .*ENOENT/);
    assert.equal(lander.rows()[0]!.state, 'failed');
  });

  it('exit 10 is said once per hold, not at every retry', async () => {
    const file = join(dir, 'stub-held.mjs');
    writeFileSync(file, 'console.log("another lander (PID 42) is landing #9"); process.exit(10);');
    const { lander, notices } = setup(['13'], file, { retryMs: 40 });
    lander.request({ repo: 'alpha', pr: 13, head: D }, 'train');
    await lander.settled('alpha');
    await new Promise((done) => setTimeout(done, 600));
    lander.stop();
    assert.equal(notices.filter((n) => n.includes('is waiting')).length, 1, notices.join('\n'));
  });

  it('a lander over its time limit is stopped, its PRs not landed with the reason, and the repository freed', async () => {
    const { lander, notices } = setup(['13'], sleeper(), { timeoutMs: 300 });
    lander.request({ repo: 'alpha', pr: 13, head: D }, 'train');
    await lander.settled('alpha');
    const row = lander.rows()[0]!;
    assert.equal(row.state, 'not-ready');
    assert.match(row.reason ?? '', /time limit/);
    assert.ok(
      notices.some((n) => /^Lander for alpha ran over its time limit/.test(n)),
      notices.join('\n'),
    );
    assert.doesNotThrow(() => lander.request({ repo: 'alpha', pr: 13, head: D }, 'one'));
    lander.stop();
  });

  it('reads each PR without blocking: an async reader is awaited', async () => {
    const file = join(dir, 'stub-0.mjs');
    writeFileSync(file, 'console.log("all done"); process.exit(0);');
    const { lander } = setup(['13'], file, {
      readPr: async () => ({ ...FIXTURE['13'], state: 'MERGED' }),
    });
    lander.request({ repo: 'alpha', pr: 13, head: D }, 'train');
    await lander.settled('alpha');
    assert.equal(lander.rows()[0]!.state, 'merged');
  });
});

describe('B-441-T18: verdicts are read again just before a queued PR lands', () => {
  const marker = join(dir, 'tool-ran');
  const tool = () => {
    const file = join(dir, 'stub-marker.mjs');
    writeFileSync(file, `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(marker)}, 'ran');`);
    return file;
  };

  it('a CHANGES verdict posted after the PR joined the queue leaves it out, said, and the tool never runs for it', async () => {
    rmSync(marker, { force: true });
    const { lander, notices } = setup(['13'], tool(), { readVerdict: async () => ({ verdict: 'CHANGES', head: D }) });
    lander.request({ repo: 'alpha', pr: 13, head: D }, 'one');
    await lander.settled('alpha');
    const row = lander.rows()[0]!;
    assert.equal(row.state, 'not-ready');
    assert.equal(row.reason, 'changes requested');
    assert.equal(notices.length, 1, notices.join('\n'));
    assert.match(notices[0]!, /^Landing alpha#13 .* did not land: changes requested\.$/);
    assert.equal(existsSync(marker), false, 'the lander must not start for a PR sent back');
  });

  it('only the sent-back PR is left out of a train; an approved one still lands', async () => {
    rmSync(marker, { force: true });
    const { lander } = setup(['11', '13'], tool(), {
      readVerdict: async (_repo, n) => (n === 11 ? { verdict: 'CHANGES', head: A } : { verdict: 'APPROVE', head: D }),
    });
    lander.request({ repo: 'alpha', pr: 11, head: A }, 'train');
    lander.request({ repo: 'alpha', pr: 13, head: D }, 'train');
    await lander.settled('alpha');
    assert.equal(lander.rows().find((r) => r.pr === 11)!.reason, 'changes requested');
    assert.equal(existsSync(marker), true);
  });

  // Requirement clarified in review of #2122: an unreadable verdict fails closed (it used to let the PR land).
  const keptOut: [string, () => Promise<{ verdict: 'APPROVE' | 'CHANGES'; head: string | null } | null>, string][] = [
    [
      'an APPROVE naming another head',
      async () => ({ verdict: 'APPROVE', head: A }),
      'the approval names another head',
    ],
    ['an APPROVE with no head', async () => ({ verdict: 'APPROVE', head: null }), 'the approval names no head'],
    ['no verdict at all', async () => null, 'no review verdict'],
    [
      'a verdict that cannot be read',
      async () => {
        throw new Error('gh down');
      },
      'the review verdict could not be read',
    ],
  ];
  for (const [what, readVerdict, reason] of keptOut)
    it(`${what} keeps the PR out (fail closed), said, and the tool never runs`, async () => {
      rmSync(marker, { force: true });
      const { lander, notices } = setup(['13'], tool(), { readVerdict });
      lander.request({ repo: 'alpha', pr: 13, head: D }, 'one');
      await lander.settled('alpha');
      const row = lander.rows()[0]!;
      assert.equal(row.state, 'not-ready');
      assert.equal(row.reason, reason);
      assert.equal(notices.length, 1, notices.join('\n'));
      assert.equal(existsSync(marker), false);
    });

  // Review of #2122: a row requested while the check runs must be read too, never started unread.
  const raceTool = (log: string) => {
    const file = join(dir, 'stub-args.mjs');
    writeFileSync(
      file,
      `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)));`,
    );
    return file;
  };
  const E = 'e'.repeat(40);
  for (const [mode, first] of [
    ['train', { verdict: 'APPROVE', head: D }],
    ['one', { verdict: 'CHANGES', head: D }],
  ] as const)
    it(`${mode}: a row requested while the verdict check runs is read before it can land`, async () => {
      const log = join(dir, `race-${mode}`);
      rmSync(log, { force: true });
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      const { lander } = setup(['13'], raceTool(log), {
        readVerdict: async (_repo, n) => {
          await gate;
          return n === 13 ? first : null;
        },
      });
      lander.request({ repo: 'alpha', pr: 13, head: D }, mode);
      await new Promise((r) => setImmediate(r));
      await new Promise((r) => setImmediate(r));
      lander.request({ repo: 'alpha', pr: 14, head: E }, mode); // no verdict at all
      release();
      await lander.settled('alpha');
      await lander.settled('alpha');
      const ran = existsSync(log) ? (JSON.parse(readFileSync(log, 'utf8')) as string[]) : [];
      assert.equal(ran.includes('14'), false, `the tool ran with ${ran.join(' ')}`);
      assert.equal(ran.includes('13'), mode === 'train');
      const row14 = lander.rows().find((r) => r.pr === 14)!;
      assert.equal(row14.state, 'not-ready');
      assert.equal(row14.reason, 'no review verdict');
    });

  it('an APPROVE naming the current head lands', async () => {
    rmSync(marker, { force: true });
    const { lander } = setup(['13'], tool(), { readVerdict: async () => ({ verdict: 'APPROVE', head: D }) });
    lander.request({ repo: 'alpha', pr: 13, head: D }, 'one');
    await lander.settled('alpha');
    assert.equal(existsSync(marker), true);
  });
});

// B-562: the PRs the queue asks for together are one run of the tool. Only the owner's own request is one PR alone.
describe('B-562: the approved PRs the queue asks for land in one run', () => {
  const logTool = (log: string) => {
    const file = join(dir, 'stub-runs.mjs');
    writeFileSync(
      file,
      `import { appendFileSync } from 'node:fs'; appendFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)) + '\\n');`,
    );
    return file;
  };
  const runs = (log: string) =>
    existsSync(log)
      ? readFileSync(log, 'utf8')
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line) as string[])
      : [];

  it('two PRs asked for by the queue start the tool once: --no-join, both numbers, an --expect for each', async () => {
    const log = join(dir, 'runs-queue');
    rmSync(log, { force: true });
    const { lander } = setup(['13', '14'], logTool(log));
    lander.request({ repo: 'alpha', pr: 13, head: D }, 'one', 'queue');
    lander.request({ repo: 'alpha', pr: 14, head: F }, 'one', 'queue');
    await lander.settled('alpha');
    await lander.settled('alpha');
    assert.deepEqual(runs(log), [
      ['--no-join', '13', '14', '--expect', `13=${D}`, '--expect', `14=${F}`, '--every', '1'],
    ]);
  });

  it("the owner's own request for one PR lands only that one, each on its own run", async () => {
    const log = join(dir, 'runs-owner');
    rmSync(log, { force: true });
    const { lander } = setup(['13', '14'], logTool(log));
    lander.request({ repo: 'alpha', pr: 13, head: D }, 'one');
    lander.request({ repo: 'alpha', pr: 14, head: F }, 'one');
    await lander.settled('alpha');
    await lander.settled('alpha');
    assert.deepEqual(runs(log), [
      ['--no-join', '13', '--expect', `13=${D}`, '--every', '1'],
      ['--no-join', '14', '--expect', `14=${F}`, '--every', '1'],
    ]);
  });

  const changed: [string, { verdict: 'APPROVE' | 'CHANGES'; head: string | null }][] = [
    ['a verdict that now asks for changes', { verdict: 'CHANGES', head: D }],
    ['an approval that names another head', { verdict: 'APPROVE', head: A }],
  ];
  for (const [what, now] of changed)
    it(`${what} leaves that PR out of the run, and the other goes on`, async () => {
      const log = join(dir, 'runs-changed');
      rmSync(log, { force: true });
      const { lander } = setup(['13', '14'], logTool(log), {
        readVerdict: async (_repo, n) => (n === 13 ? now : { verdict: 'APPROVE', head: F }),
      });
      lander.request({ repo: 'alpha', pr: 13, head: D }, 'one', 'queue');
      lander.request({ repo: 'alpha', pr: 14, head: F }, 'one', 'queue');
      await lander.settled('alpha');
      await lander.settled('alpha');
      assert.deepEqual(runs(log), [['--no-join', '14', '--expect', `14=${F}`, '--every', '1']]);
      assert.equal(lander.rows().find((r) => r.pr === 13)!.state, 'not-ready');
    });

  it('a failed PR is named, and the others of the run land', { skip, timeout: 60_000 }, async () => {
    const { lander, notices } = setup(['11', '13', '14']);
    for (const n of ['11', '13', '14'])
      lander.request({ repo: 'alpha', pr: Number(n), head: heads[n]! }, 'one', 'queue');
    await lander.settled('alpha');
    assert.deepEqual(
      lander.rows().map((r) => [r.pr, r.state]),
      [
        [11, 'failed'],
        [13, 'merged'],
        [14, 'merged'],
      ],
    );
    assert.ok(
      notices.includes(`Landing alpha#11 (coding job job-1) did not land: check failed: lint (${LOG}).`),
      notices.join('\n'),
    );
    assert.ok(
      notices.some((n) => n.startsWith('Lander for alpha landed #13, #14; not landed: #11')),
      notices.join('\n'),
    );
  });
});

describe('words', () => {
  it('names the exits, the owning job and the run', () => {
    assert.equal(exitWords(10), 'another lander holds this repository');
    assert.equal(exitWords(143), 'the lander was stopped');
    assert.equal(jobOfBranch('coding/f-191-t07-1a2b3c4d'), 'f-191-t07-1a2b3c4d');
    assert.equal(jobOfBranch('queue-a/batch-50'), null);
    assert.equal(
      landingNotice({ repo: 'alpha', pr: 4, reason: 'conflicts with its base' }, null),
      'Landing alpha#4 (no coding job owns it) did not land: conflicts with its base.',
    );
    assert.equal(runNotice('alpha', 0, [4, 5], []), 'Lander for alpha landed #4, #5 (exit 0: every PR landed).');
  });
});

describe('F-191-T12: a PR not landed proposes its coding job follow-up card', () => {
  it(
    'a failed check of a coding job PR proposes the card with a fixed prompt; a PR no job owns proposes none',
    { skip, timeout: 60_000 },
    async () => {
      const proposed: { job: string; prompt: string }[] = [];
      const { lander, notices } = setup(['11', '12', '13'], undefined, {
        proposeFollowup: (job: string, prompt: string) => {
          proposed.push({ job, prompt });
          return true;
        },
      });
      for (const n of ['11', '12', '13']) lander.request({ repo: 'alpha', pr: Number(n), head: heads[n]! }, 'train');
      await lander.settled('alpha');
      assert.equal(proposed.length, 1, JSON.stringify(proposed));
      assert.equal(proposed[0]!.job, 'job-1');
      const prompt = proposed[0]!.prompt;
      assert.match(prompt, /alpha#11/);
      assert.match(prompt, /check failed: lint/);
      assert.ok(prompt.includes(LOG), prompt);
      assert.match(prompt, /merge the base/i);
      assert.match(prompt, /never rebase/i);
      assert.ok(
        notices.some((n) => n.startsWith('Landing alpha#11 (coding job job-1)') && /follow-up card/.test(n)),
        notices.join('\n'),
      );
      assert.ok(!notices.some((n) => n.startsWith('Landing alpha#12') && /follow-up card/.test(n)));
    },
  );

  it('a card that cannot be proposed leaves the notice as it was', { skip, timeout: 60_000 }, async () => {
    const { lander, notices } = setup(['11'], undefined, { proposeFollowup: () => false });
    lander.request({ repo: 'alpha', pr: 11, head: A }, 'one');
    await lander.settled('alpha');
    assert.deepEqual(notices, [`Landing alpha#11 (coding job job-1) did not land: check failed: lint (${LOG}).`]);
  });
});

describe('F-191-T12: exit 1 (GitHub did not answer) retries, at most 3 times', () => {
  const counted = () => {
    const runs = join(dir, 'exit1-runs');
    rmSync(runs, { force: true });
    const file = join(dir, 'stub-exit1.mjs');
    writeFileSync(
      file,
      `import { appendFileSync } from 'node:fs'; appendFileSync(${JSON.stringify(runs)}, 'x');
console.log('GitHub did not answer'); process.exit(1);`,
    );
    return { file, count: () => (existsSync(runs) ? readFileSync(runs, 'utf8').length : 0) };
  };

  it('the rows wait after exit 1 and the lander runs again later', async () => {
    const { file, count } = counted();
    const { lander } = setup(['13'], file, { retryMs: 5_000 });
    lander.request({ repo: 'alpha', pr: 13, head: D }, 'train');
    await lander.settled('alpha');
    assert.equal(lander.rows()[0]!.state, 'waiting');
    assert.equal(count(), 1);
    lander.stop();
  });

  it('after 3 retries the rows are failed with the reason, and it stops', async () => {
    const { file, count } = counted();
    const { lander, notices } = setup(['13'], file, { retryMs: 30 });
    lander.request({ repo: 'alpha', pr: 13, head: D }, 'train');
    await lander.settled('alpha');
    await new Promise((done) => setTimeout(done, 800));
    await lander.settled('alpha');
    assert.equal(count(), 4, 'the first run and 3 retries');
    const row = lander.rows()[0]!;
    assert.equal(row.state, 'failed');
    assert.match(row.reason ?? '', /GitHub did not answer/);
    assert.ok(
      notices.some((n) => /GitHub did not answer/.test(n) && /Not landed|3 times/.test(n)),
      notices.join('\n'),
    );
    await new Promise((done) => setTimeout(done, 200));
    assert.equal(count(), 4, 'no fifth run');
    lander.stop();
  });
});

describe('Land and Add to train are always the owner card (Blue)', () => {
  it('registered write-external with owner: true, with card words in en and it', () => {
    for (const name of ['github.land_pr', 'github.train_add']) {
      const tool = builtinTools.find((t) => t.name === name);
      assert.deepEqual(tool && { effect: tool.effect, owner: tool.owner }, { effect: 'write-external', owner: true });
      // B-341: a descriptor and, with Misato's tools grouped by subject, a planner doc under agency
      assert.ok(builtinToolDescriptors.some((d) => d.name === name));
      assert.equal(toolDocs.find((d) => d.name === name)?.subject, 'agency');
    }
    const args = { repo: 'alpha', pr: 7, head: A };
    assert.equal(githubCardText('github.land_pr', args, 'en'), 'alpha#7 at aaaaaaaa: land this PR alone when green');
    assert.equal(
      githubCardText('github.train_add', args, 'it'),
      'alpha#7 su aaaaaaaa: aggiungi la PR al prossimo treno di merge',
    );
  });
});
