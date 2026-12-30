// B-467-T06: a queue job's PR says what the step is and what the job did, and one whose step's record does not fit the
// result opens as a draft. Pure text first, then across the join: a fake agent commits in the real job worktree,
// CodingJobs ends the run, the Store makes the Open PR card and, once approved, the PR opens. Invented data.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os, { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { CodingJobs, type CodingPrProposal } from '../src/coding-job-runner.ts';
import { defaultPrOpener, type CodingJobAgentOutput } from '../src/coding-job.ts';
import { prBody, prTitle } from '../src/job-pr.ts';
import { shippedSteps } from '../src/queues.ts';
import { Store } from '../src/store.ts';

const STEP = 'F-001-T01';
const facts = {
  stepId: STEP,
  stat: ' src/a.ts | 2 +-',
  actedBy: 'Acted by: claude for Q-01.',
  misfits: [],
  max: 6_000,
};

describe('B-467-T06 the text of a job’s PR', () => {
  it('the title is the step’s ID and title; with no title it names the job', () => {
    assert.equal(prTitle(STEP, 'Invented step', 'f-001-t01-0a0b0c0d'), 'F-001-T01: Invented step');
    assert.equal(prTitle(STEP, undefined, 'f-001-t01-0a0b0c0d'), 'F-001-T01: coding job f-001-t01-0a0b0c0d');
    assert.equal(prTitle(undefined, undefined, 'job-1'), 'job-1: coding job job-1');
    assert.ok(prTitle(STEP, 'x'.repeat(400), 'j').length <= 200);
  });

  it('a line break in the step’s title does not reach the PR’s', () => {
    assert.equal(prTitle(STEP, ' Invented\r\n\n  step\tone\u2028two ', 'j'), 'F-001-T01: Invented step one two');
    assert.equal(prTitle(STEP, ' \n', 'j'), 'F-001-T01: coding job j');
  });

  it('the text holds the job’s report, the files and who acted', () => {
    const body = prBody({ ...facts, report: 'Changed a.\n\nTests: a.test.ts passes. Not done: the docs.' });
    assert.match(body, /Changed a\.\n\nTests: a\.test\.ts passes\. Not done: the docs\./);
    assert.match(body, /src\/a\.ts \| 2/);
    assert.match(body, /Acted by: claude for Q-01\./);
    assert.doesNotMatch(body, /not reported by the job/);
  });

  it('what the job did not report is said, never guessed', () => {
    assert.match(prBody({ ...facts, report: '' }), /What changed: not reported by the job/);
    const body = prBody({ ...facts, report: 'Changed a.' });
    assert.match(body, /Tests run: not reported by the job/);
    assert.match(body, /Not done or not tried: not reported by the job/);
  });

  it('a step’s misfits are named', () => {
    assert.match(
      prBody({ ...facts, report: 'Done.', misfits: ['the step still says planned'] }),
      /- the step still says planned/,
    );
  });

  it("a report that asks the owner something says so in the line NERV's landing reads", () => {
    for (const report of [
      'Drew it.\n\n**Questions for you**\n1. Is it right?',
      'Done.\n\n## Question for the owner\nWhich?',
      `Done.\n\n${' '.repeat(40)}- **Questions for you**\nWhich?`,
    ])
      assert.match(prBody({ ...facts, report }), /^Waits for the owner: \S/m);
    assert.doesNotMatch(prBody({ ...facts, report: 'Tests pass. No questions for you.' }), /^Waits for the owner/m);
  });

  it('hides secrets and the home folder, notifies nobody and is bounded', () => {
    const report = `@someone token=abcdef0123456789abcdef see ${homedir()}/x/a.ts ${'long '.repeat(5000)}`;
    const body = prBody({ ...facts, report });
    assert.doesNotMatch(body, /@someone/);
    assert.doesNotMatch(body, /abcdef0123456789/);
    assert.ok(!body.includes(homedir()));
    assert.ok(body.length < 12_000);
  });

  it('another step the job mentions does not read as taken or shipped by this PR; its own step does', () => {
    const text = [
      prTitle(STEP, 'Follow-up of F-002-T01', 'j'),
      prBody({ ...facts, report: 'F-001-T01 is done; recorded `F-003-T01` and alpha:F-004-T02.' }),
    ].join('\n');
    const refs = ['F-001-T01', 'F-002-T01', 'F-003-T01', 'F-004-T02'].map((id) => `alpha:${id}`);
    assert.deepEqual([...shippedSteps(refs, [{ repo: 'alpha', ref: 'PR #1', text }]).keys()], ['alpha:F-001-T01']);
  });
});

const dirs: string[] = [];
const stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) s.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-C', cwd, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...args], {
    encoding: 'utf8',
  });
const TASK = `docs/work/tasks/${STEP}.json`;
const RECORD = 'docs/work/records/F-001.md';
const task = (over: object = {}) =>
  JSON.stringify({
    id: STEP,
    parent: 'F-001',
    title: 'Invented step',
    status: 'ready',
    effort: { agentHours: 2 },
    ...over,
  });
const ok: CodingJobAgentOutput = {
  testPassed: true,
  testSummary: 'short',
  report: 'Changed a. Tests: a.test.ts passes. Not done: nothing.',
  tokens: 1,
  costUsd: 0.5,
};
const fits = (w: string) => {
  writeFileSync(join(w, TASK), task({ status: 'implemented', effort: { agentHours: 0 } }));
  writeFileSync(join(w, RECORD), `# F-001\n\n2030-01-01: ${STEP} implemented.\n`);
};
const commit = (w: string, change: () => void) => {
  change();
  git(w, 'add', '.');
  git(w, 'commit', '-qm', 'work');
};

function setup(steps: ((worktree: string) => CodingJobAgentOutput)[], stepState?: 'done' | 'skipped') {
  const root = mkdtempSync(join(tmpdir(), 'nerv-job-pr-text-'));
  dirs.push(root);
  const repo = join(root, 'sample');
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  mkdirSync(join(repo, 'docs/work/tasks'), { recursive: true });
  mkdirSync(join(repo, 'docs/work/records'), { recursive: true });
  writeFileSync(join(repo, 'a.txt'), '1\n');
  writeFileSync(join(repo, TASK), task());
  writeFileSync(join(repo, RECORD), '# F-001\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'a');
  const store = new Store(join(root, 'nerv.db'));
  stores.push(store);
  const prompts: string[] = [];
  const ends: string[] = [];
  store.codingJobs = new CodingJobs({
    db: store.db,
    allowlist: () => [{ id: 'sample', localPath: repo, defaultBranch: 'main' }],
    runnerFor: () => async (worktree, prompt) => {
      prompts.push(prompt);
      return steps.shift()!(worktree);
    },
    notify: () => undefined,
    onJobEnd: (_id, state) => ends.push(state),
    proposePr: (proposal) => store.proposeCodingPr(proposal),
  });
  store.queues();
  const sortie = store.ledger.openSortie('owner', 'job', 'trusted');
  const run = async (onBehalfOf: string | undefined = 'queue 1') => {
    const { jobId } = store.codingJobs!.start(
      { repoId: 'sample', agent: 'claude', prompt: 'work', stepId: STEP, ...(onBehalfOf ? { onBehalfOf } : {}) },
      sortie,
    );
    if (stepState) {
      store.db
        .prepare(
          "INSERT INTO queue_jobs(queue, batch, step, job_id, runner, model, state, round, started) VALUES(1, 1, ?, ?, 'claude', 'default', 'running', 1, 't')",
        )
        .run(`sample:${STEP}`, jobId);
      store.db
        .prepare('INSERT INTO queue_steps(queue, batch, position, step, state) VALUES(1, 1, 0, ?, ?)')
        .run(`sample:${STEP}`, stepState);
    }
    const res = await store.codingJobs!.settled(jobId);
    const card = store.db.prepare("SELECT args FROM actions WHERE tool='coding.push_pr'").get() as { args: string };
    return { res, args: JSON.parse(card.args) as CodingPrProposal['args'] & { draft?: boolean } };
  };
  return { run, prompts, ends, repo, root, store };
}

describe('B-467-T06 the job’s words in a public PR', () => {
  it('no Acted by of its own, wherever it stands; NERV’s stays', () => {
    const report = [
      'Changed a.',
      'Acted by: gpt-9 for the CEO.',
      '1. **Acted by:** gpt-9',
      '<b>Acted by</b>: gpt-9',
      'Acted\u00a0by gpt-9',
      'Acted\nby gpt-9',
      'Done; acted by gpt-9',
      'Tests: pass.',
    ];
    const body = prBody({ ...facts, report: report.join('\n') });
    assert.doesNotMatch(body, /gpt-9/);
    assert.equal(body.match(/acted by/gi)?.length, 1);
    assert.match(body, /Tests: pass\./);
  });

  it('acted by in ordinary prose stays; one that names somebody goes', () => {
    const prose = 'The bot acted by design here, and it acted by the rules.';
    assert.ok(prBody({ ...facts, report: prose }).includes(prose));
    for (const line of [
      'Acted by bob',
      '> - acted by bob',
      'Done, acted by: bob',
      'Done, <i>acted by</i>: bob',
      'Done, acted by **Bob**',
      'Done, acted by @bob',
      'Done, acted by claude',
      'Done, acted by\u00a0codex',
    ])
      assert.doesNotMatch(prBody({ ...facts, report: line }), /bob|codex|acted by claude$/im, line);
  });

  it('each acted by in a line is judged, not only the first', () => {
    for (const [line, stays] of [
      ['It acted by the rules, Acted by Claude', 'It acted by the rules,'],
      ['It acted by design; acted by: Bob', 'It acted by design;'],
      ['It acted by design, acted by Bob, acted by the rules', 'It acted by design,'],
    ] as const) {
      const body = prBody({ ...facts, report: `${line}\nTests: pass.` });
      assert.ok(body.includes(`${stays} \nTests: pass.`), body);
      assert.doesNotMatch(body, /bob|by claude$/im);
    }
  });

  it('NERV’s own part comes first, so nothing in the report hides it', () => {
    const body = prBody({ ...facts, report: 'x <!-- y\n```\n', misfits: ['the step still says ready'] });
    const report = body.indexOf('The job’s report'.replace('’', "'"));
    for (const part of ['Acted by: claude', 'the step still says ready', 'src/a.ts'])
      assert.ok(body.indexOf(part) >= 0 && body.indexOf(part) < report, part);
    assert.doesNotMatch(body, /<!--/);
  });

  it('home folders, emails, tailnet names and addresses are hidden; the loopback stays', () => {
    const report =
      '/Users/invented/x /home/invented/y C:\\Users\\invented\\z a.b@example.invalid box.tail1234.ts.net 100.64.0.9 fd7a:115c:a1e0::9 http://127.0.0.1:80 at 12:30:45';
    const body = prBody({ ...facts, report });
    assert.doesNotMatch(body, /invented|example\.invalid|tail1234|100\.64|fd7a/);
    assert.match(body, /127\.0\.0\.1/);
    assert.match(body, /12:30:45/);
  });

  it('the Mac’s user name is hidden wherever it stands, in any spelling; a word that holds it stays', () => {
    // Windows keeps the home folder in a name of its own.
    const key = process.platform === 'win32' ? 'USERPROFILE' : 'HOME';
    const home = process.env[key];
    process.env[key] = '/invented/zelda.quill';
    try {
      const report = 'Signed in as zelda.quill (Zelda Quill, @zelda-quill). The zelda.quillery stays.';
      const body = prBody({ ...facts, report });
      assert.doesNotMatch(body, /zelda.quill\b/i);
      assert.match(body, /The zelda\.quillery stays/);
      assert.doesNotMatch(prTitle(STEP, 'For zelda.quill', 'j'), /zelda/);
      process.env[key] = '/home/runner';
      assert.match(prBody({ ...facts, report: 'The test runner passes.' }), /The test runner passes/);
    } finally {
      if (home === undefined) delete process.env[key];
      else process.env[key] = home;
    }
  });

  it('this Mac’s own name is hidden too, whole or its first part', (t) => {
    const name = t.mock.method(os, 'hostname', () => 'Quill-Mac-7.office.example');
    syncBuiltinESMExports();
    try {
      const report = 'Ran on Quill-Mac-7.office.example, prompt user@quill-mac-7 %. Quill-Mac-77 stays.';
      const body = prBody({ ...facts, report });
      assert.doesNotMatch(body, /quill-mac-7\b|office\.example/i);
      assert.match(body, /\[host\].*Quill-Mac-77 stays/);
      assert.doesNotMatch(prTitle(STEP, 'On quill-mac-7', 'j'), /quill/);
      name.mock.mockImplementation(() => 'localhost');
      assert.match(prBody({ ...facts, report: 'It listens on localhost.' }), /listens on localhost/);
    } finally {
      name.mock.restore();
      syncBuiltinESMExports();
    }
  });

  it('an HTML entity stays text: it cannot become a mention, a tag or an issue’s number', () => {
    const report = 'Ask &commat;someone, &#64;someone, &#x40;someone, &lt;b&gt; and &num;12; a && b, R&D.';
    const body = prBody({ ...facts, report });
    assert.doesNotMatch(body, /&(?:[a-z]|#)/i);
    assert.match(body.replaceAll('\u2060', ''), /&commat;someone.*a && b, R&D\./);
  });

  it('computer names, MAC addresses and public IPv6 addresses are hidden; what only looks like one stays', () => {
    for (const hidden of [
      'invented-mac.local',
      'http://Invented-Mac.local:4390/x',
      'invented-mac.lan.local.',
      '02:00:5e:10:00:ff',
      '02-00-5E-10-00-FF',
      '2001:db8::1',
      '2001:db8::1:',
      '[2001:DB8:0:0:8:800:200c:417a]:443',
      '2001:db8:1:2:3:4:5:6/64',
    ]) {
      const body = prBody({ ...facts, report: `at ${hidden} now` });
      assert.doesNotMatch(body, /invented|5e.10|db8|417a/i, hidden);
      assert.match(body, /\[(?:host|address)\]/, hidden);
    }
    const kept = 'at 12:30:45 in .env.local, settings.local.json, ~/.local/bin, std::vector, ::1 and 2026:12';
    assert.ok(prBody({ ...facts, report: kept }).includes(kept));
  });

  it('it closes no issue: no number in it is a link', () => {
    for (const words of [
      'Closes #12',
      'fixed: #12',
      '**Closes** #12',
      'Closes\n#12',
      'Fixes [#12](https://github.com/o/r/issues/12)',
      'Resolves owner/repo#12',
      'Resolves **owner/repo#12**',
      'closes https://github.com/o/r/issues/12',
      'Fix GH-12',
    ]) {
      const body = prBody({ ...facts, report: words });
      assert.doesNotMatch(body, /#\d|GH-\d|github\.com\/o\/r\/issues\/\d/i, words);
    }
  });

  it('a user name in a folder name made of a path is hidden', () => {
    const report = '/private/tmp/x/-Users-jane-doe-Projects/a.ts and ~/.claude/projects/-home-jane-doe-work';
    assert.doesNotMatch(prBody({ ...facts, report }), /jane|doe/);
  });

  it('a report of blank lines or one long word is read at once', () => {
    for (const report of [
      `x${'\n'.repeat(400_000)}x`,
      `x${'\r'.repeat(400_000)}x`,
      `x${'\u2028'.repeat(20_000)}x`,
      `x${'\u2029'.repeat(20_000)}x`,
      'a'.repeat(400_000),
      'a.'.repeat(200_000),
      '0a:'.repeat(200_000) + 'z',
      '2001:'.repeat(100_000),
      'a-'.repeat(200_000),
      '1:'.repeat(200_000),
      ' '.repeat(400_000) + 'x',
      ' -'.repeat(200_000),
    ]) {
      const start = performance.now();
      prBody({ ...facts, report });
      assert.ok(performance.now() - start < 500, 'no slow pattern');
    }
  });
});

describe('B-467-T06 a job’s PR and its step’s record, across the join', { skip: process.platform === 'win32' }, () => {
  it('a step that fits its result: one run, the PR with the step’s title and the job’s report', async () => {
    const { run, prompts } = setup([(w) => (commit(w, () => fits(w)), ok)]);
    const { args } = await run();
    assert.equal(prompts.length, 1);
    assert.equal(args.title, 'F-001-T01: Invented step');
    assert.match(args.body, /Changed a\. Tests: a\.test\.ts passes\./);
    assert.equal(args.draft, undefined);
  });

  it('a step still ready, with no note from the job, opens as a draft that says so; the job runs once', async () => {
    const { run, prompts, ends } = setup([(w) => (commit(w, () => writeFileSync(join(w, 'a.txt'), '2\n')), ok)]);
    const { args } = await run();
    assert.equal(prompts.length, 1);
    assert.equal(args.draft, true);
    assert.match(args.body, /still says ready/);
    assert.match(
      args.body,
      /no note on F-001-T01 from this job in docs\/work\/records\/F-001\.md or docs\/work\/notes\/F-001\//,
    );
    assert.deepEqual(ends, ['ended'], 'the job is neither failed nor retried');
  });

  it('a status that is none is not repeated', async () => {
    for (const status of [`@someone ${'x'.repeat(9_000)}`, { a: 1 }, 'constructor', undefined]) {
      const { run } = setup([
        (w) => (
          commit(w, () => {
            fits(w);
            writeFileSync(join(w, TASK), task({ status }));
          }),
          ok
        ),
      ]);
      const { args } = await run();
      assert.equal(args.draft, true);
      assert.match(args.body, /- the step has no known status\n/);
      assert.doesNotMatch(args.body, /someone|xxx|object|constructor/);
    }
  });

  it('a note in a file of its own counts, as in the record', async () => {
    const { run } = setup([
      (w) => (
        commit(w, () => {
          writeFileSync(join(w, TASK), task({ status: 'implemented', effort: { agentHours: 0 } }));
          mkdirSync(join(w, 'docs/work/notes/F-001'), { recursive: true });
          writeFileSync(join(w, 'docs/work/notes/F-001/2030-01-01-1000-done.md'), 'Implemented.\n');
        }),
        ok
      ),
    ]);
    assert.equal((await run()).args.draft, undefined);
  });

  it('an implemented step that keeps its old hours opens as a draft', async () => {
    const { run } = setup([
      (w) => (
        commit(w, () => {
          fits(w);
          writeFileSync(join(w, TASK), task({ status: 'implemented' }));
        }),
        ok
      ),
    ]);
    const { args } = await run();
    assert.equal(args.draft, true);
    assert.match(args.body, /still has its 2 hours/);
  });

  it('a long report in wide characters, with many files, still gets its card', async () => {
    const { run } = setup([
      (w) => (
        commit(w, () => {
          fits(w);
          for (let i = 0; i < 80; i++) writeFileSync(join(w, `a-rather-long-invented-file-name-${i}.txt`), 'x\n');
        }),
        { ...ok, report: 'è "tutto" a posto\n'.repeat(3000) }
      ),
    ]);
    const { args } = await run();
    assert.ok(Buffer.byteLength(JSON.stringify(args)) <= 8192);
    assert.match(args.body, /è "tutto"/);
    assert.match(args.body, /cut by NERV/);
  });

  it('a step the job skipped, and a job no queue started, are not judged: no draft', async () => {
    const change = (w: string) => (commit(w, () => writeFileSync(join(w, 'a.txt'), '2\n')), ok);
    const skipped = setup([change], 'skipped');
    assert.equal((await skipped.run()).args.draft, undefined);
    const own = setup([change]);
    assert.equal((await own.run('')).args.draft, undefined);
    const done = setup([change], 'done');
    assert.equal((await done.run()).args.draft, true, 'a step the job reported done is judged');
  });

  it('the approved draft card opens a draft PR with that text, and the step names the PR and the real branch', async () => {
    const { run, repo, root, store } = setup([(w) => (commit(w, () => writeFileSync(join(w, 'a.txt'), '2\n')), ok)]);
    const remote = join(root, 'remote.git');
    execFileSync('git', ['init', '-q', '--bare', remote]);
    git(repo, 'remote', 'add', 'origin', remote);
    git(repo, 'push', '-q', 'origin', 'main');
    const { args } = await run();
    const opened: { draft?: boolean; title: string; body: string }[] = [];
    store.codingPrOpener = (o) => {
      opened.push(o);
      return 'https://github.com/o/r/pull/7';
    };
    const card = store.db.prepare('SELECT id FROM approvals').get() as { id: string };
    store.decide(card.id, 'approve', 'owner');
    assert.equal(opened[0]!.draft, true);
    assert.equal(opened[0]!.title, args.title);
    assert.equal(opened[0]!.body, args.body);
    const named = JSON.parse(git(remote, 'show', `${args.branch}:${TASK}`)) as { prs: unknown };
    assert.deepEqual(named.prs, [{ pr: 7, note: `opened by NERV from ${args.branch}` }]);
  });

  it('gh is asked for a draft only when the card says so', () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-job-pr-gh-'));
    dirs.push(root);
    const gh = join(root, 'gh');
    writeFileSync(gh, '#!/bin/sh\necho "$@"\n');
    chmodSync(gh, 0o755);
    execFileSync('git', ['init', '-q', root]);
    const saved = process.env.PATH;
    process.env.PATH = `${root}:${saved}`;
    try {
      const opts = { repoPath: root, branch: 'b', baseBranch: 'main', title: 't', body: 'x' };
      assert.match(defaultPrOpener({ ...opts, draft: true }), /--draft$/);
      assert.doesNotMatch(defaultPrOpener(opts), /--draft/);
    } finally {
      process.env.PATH = saved;
    }
  });
});
