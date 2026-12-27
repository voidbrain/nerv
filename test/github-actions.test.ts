// F-191-T06: Update from main and Rerun failed check as approval-card actions bound to the PR head
// (docs/design/F-191-T02.md, build part 2, with the nine changes of the 2026-12-11 design review). The executors run
// with a fake gh on PATH that logs its argv; the gate's checks run through runtime.act and a Misato-planned step.
// Neutral invented data.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { builtinTools, execute, toolDocs, type ReminderBackend } from '../src/executors.ts';
import { ballot, defaultPolicy } from '../src/policy.ts';
import { failedRunsFor, parsePrTarget, writeRefusal } from '../src/github-actions.ts';
import { parsePrState, PrStateReader } from '../src/pr-state.ts';
import { githubCardText, needCards } from '../src/needs-view.ts';
import { card } from '../src/telegram.ts';
import { REFUSED_BEFORE_GATE, RpcFault } from '../src/rpc.ts';

const HEAD = 'c'.repeat(40);
const MOVED = 'd'.repeat(40);
const TOOLS = ['github.update_branch', 'github.rerun_failed'] as const;

// The fake gh: every call is logged as one JSON line; answers come from files the test writes.
const bin = mkdtempSync(join(tmpdir(), 'nerv-fake-gh-'));
const log = join(bin, 'calls.jsonl');
writeFileSync(
  join(bin, 'gh'),
  `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const dir = ${JSON.stringify(bin)};
const args = process.argv.slice(2);
fs.appendFileSync(path.join(dir, 'calls.jsonl'), JSON.stringify({ args, repo: process.env.GH_REPO ?? null, host: process.env.GH_HOST ?? null }) + '\\n');
const read = (f) => fs.readFileSync(path.join(dir, f), 'utf8');
if (args[0] === 'pr' && args[1] === 'view') process.stdout.write(read('pr.json'));
else if (args[0] === 'api' && args.some((a) => a.endsWith('/update-branch'))) {
  if (fs.existsSync(path.join(dir, 'moved'))) {
    process.stderr.write('gh: Head commit does not match expected head sha (HTTP 422)\\n');
    process.exit(1);
  }
  if (fs.existsSync(path.join(dir, 'conflict'))) {
    process.stderr.write('gh: merge conflict between base and head (HTTP 422)\\n');
    process.exit(1);
  }
  process.stdout.write('{"message":"Updating pull request branch."}');
} else if (args[0] === 'api' && args.some((a) => a.includes('/actions/runs?'))) process.stdout.write(read('runs.json'));
else if (args[0] === 'api' && args.some((a) => a.endsWith('/rerun-failed-jobs'))) process.stdout.write('');
else process.exit(9);
`,
);
chmodSync(join(bin, 'gh'), 0o755);
const calls = (): string[][] =>
  existsSync(log)
    ? readFileSync(log, 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((l) => (JSON.parse(l) as { args: string[] }).args)
    : [];
const clearCalls = () => writeFileSync(log, '');
const prView = (over: Record<string, unknown> = {}) =>
  writeFileSync(
    join(bin, 'pr.json'),
    JSON.stringify({
      state: 'OPEN',
      isDraft: false,
      isCrossRepository: false,
      mergeable: 'MERGEABLE',
      mergeStateStatus: 'BEHIND',
      headRefOid: HEAD,
      headRefName: 'feature/invented',
      baseRefName: 'main',
      headRepositoryOwner: { login: 'voidbrain' },
      statusCheckRollup: [{ name: 'check', status: 'COMPLETED', conclusion: 'FAILURE' }],
      ...over,
    }),
  );

const home = mkdtempSync(join(tmpdir(), 'nerv-github-actions-'));
const writeConfig = (extra: Record<string, unknown> = {}) =>
  writeFileSync(
    join(home, 'config.json'),
    JSON.stringify({
      codingRepos: [{ id: 'alpha', localPath: '/invented/alpha', defaultBranch: 'main' }],
      ...extra,
    }),
  );
const backend = { home } as ReminderBackend;
const savedPath = process.env.PATH;

before(() => {
  process.env.PATH = bin + delimiter + (savedPath ?? '');
  // GH_REPO and GH_HOST in the service's environment cannot redirect a write.
  process.env.GH_REPO = 'someone/else';
  process.env.GH_HOST = 'gh.invalid';
  writeConfig();
  prView();
  writeFileSync(join(bin, 'runs.json'), JSON.stringify({ workflow_runs: [] }));
});
after(() => {
  process.env.PATH = savedPath;
  delete process.env.GH_REPO;
  delete process.env.GH_HOST;
  rmSync(bin, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

describe('registration (review change 9)', () => {
  it('both are write-external card tools with docs, so even at Sync Ratio 100 they wait for the owner', () => {
    for (const name of TOOLS) {
      const tool = builtinTools.find((t) => t.name === name);
      assert.deepEqual(tool && { effect: tool.effect, card: tool.card }, { effect: 'write-external', card: true });
      assert.ok(toolDocs.some((d) => d.name === name));
      const b = ballot(
        { tool: name, args: {}, stage: 'production', trust: 'trusted', cost: 0 },
        tool,
        { ...defaultPolicy, syncThreshold: 0 },
        0,
        { seat: 'casper', vote: 'approve', reason: 'Matches.', confidence: 1 },
      );
      assert.equal(b.outcome, 'approval');
    }
  });
});

describe('arguments (review change 6): refused before gh spawns', () => {
  const ok = { repo: 'alpha', pr: 7, head: HEAD };
  const bad: [string, Record<string, unknown>, RegExp][] = [
    ['an extra argument', { ...ok, rebase: true }, /Arguments allowed: repo, pr, head/],
    ['a repository outside codingRepos', { ...ok, repo: 'gamma' }, /coding allowlist/],
    ['pr as a string', { ...ok, pr: '7' }, /pr must be/],
    ['pr zero', { ...ok, pr: 0 }, /pr must be/],
    ['pr not whole', { ...ok, pr: 7.5 }, /pr must be/],
    ['pr unsafe', { ...ok, pr: 2 ** 60 }, /pr must be/],
    ['a short head', { ...ok, head: 'c'.repeat(7) }, /head must be/],
    ['an uppercase head', { ...ok, head: 'C'.repeat(40) }, /head must be/],
  ];
  for (const [what, args, error] of bad)
    it(`${what} throws in both executors and gh never runs`, async () => {
      clearCalls();
      for (const tool of TOOLS)
        await assert.rejects(async () => execute(backend, tool, args, { ownerApproved: true }), error);
      assert.deepEqual(calls(), []);
    });
  it('parsePrTarget keeps a good target', () => {
    assert.deepEqual(parsePrTarget(ok, ['alpha']), ok);
  });
});

describe('the PR at approval (review change 5): a table, no write call on a refusal', () => {
  const state = (over: Record<string, unknown> = {}) =>
    parsePrState('alpha', 7, {
      state: 'OPEN',
      isDraft: false,
      isCrossRepository: false,
      headRefOid: HEAD,
      headRefName: 'feature/invented',
      baseRefName: 'main',
      headRepositoryOwner: { login: 'voidbrain' },
      ...over,
    });
  const table: [string, Record<string, unknown>, RegExp | null][] = [
    ['open, same repository, on the default branch', {}, null],
    ['closed', { state: 'CLOSED' }, /closed/],
    ['merged', { state: 'MERGED' }, /merged/],
    ['draft', { isDraft: true }, /draft/],
    ['cross-repository', { isCrossRepository: true }, /fork/],
    ['head owned by someone else', { headRepositoryOwner: { login: 'someone' } }, /fork/],
    ['no head owner', { headRepositoryOwner: null }, /fork/],
    ['a base other than the default branch', { baseRefName: 'release' }, /release/],
    ['a new head', { headRefOid: MOVED }, /new head/],
  ];
  for (const [what, over, refusal] of table)
    it(what, () => {
      const why = writeRefusal(state(over), HEAD, 'main');
      if (refusal) assert.match(String(why), refusal);
      else assert.equal(why, null);
    });
  it(
    'the executors read the PR through gh and write nothing when it refuses',
    { skip: process.platform === 'win32' ? 'the fake gh is a node script; execFile cannot run it on Windows' : false },
    async () => {
      for (const over of [{ state: 'MERGED' }, { isDraft: true }, { isCrossRepository: true }, { headRefOid: MOVED }]) {
        prView(over);
        clearCalls();
        for (const tool of TOOLS)
          await assert.rejects(async () =>
            execute(backend, tool, { repo: 'alpha', pr: 7, head: HEAD }, { ownerApproved: true }),
          );
        assert.deepEqual(
          calls().map((c) => c.slice(0, 2)),
          [
            ['pr', 'view'],
            ['pr', 'view'],
          ],
        );
      }
      prView();
    },
  );
});

describe('github.update_branch (review change 3)', () => {
  it(
    'asks GitHub to update the branch only if its head is still the card head; never a rebase',
    { skip: process.platform === 'win32' ? 'the fake gh is a node script; execFile cannot run it on Windows' : false },
    async () => {
      prView();
      clearCalls();
      await execute(backend, 'github.update_branch', { repo: 'alpha', pr: 7, head: HEAD }, { ownerApproved: true });
      const all = calls();
      assert.deepEqual(all.at(-1), [
        'api',
        '-X',
        'PUT',
        'repos/voidbrain/alpha/pulls/7/update-branch',
        '-f',
        `expected_head_sha=${HEAD}`,
      ]);
      assert.deepEqual(all[0]!.slice(0, 5), ['pr', 'view', '7', '--repo', 'voidbrain/alpha']);
      assert.ok(!all.flat().some((a) => /rebase/.test(a)));
      const env = readFileSync(log, 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l) as { repo: string | null; host: string | null });
      assert.ok(
        env.every((e) => e.repo === null && e.host === null),
        'GH_REPO and GH_HOST are not passed to gh',
      );
    },
  );
  it(
    "GitHub's 422 for a moved head reads as a new head",
    { skip: process.platform === 'win32' ? 'the fake gh is a node script; execFile cannot run it on Windows' : false },
    async () => {
      writeFileSync(join(bin, 'moved'), '');
      try {
        await assert.rejects(
          async () =>
            execute(backend, 'github.update_branch', { repo: 'alpha', pr: 7, head: HEAD }, { ownerApproved: true }),
          /new head/,
        );
      } finally {
        rmSync(join(bin, 'moved'));
      }
    },
  );
  it(
    'another 422 (a merge conflict) is passed through, not read as a new head',
    { skip: process.platform === 'win32' ? 'the fake gh is a node script; execFile cannot run it on Windows' : false },
    async () => {
      writeFileSync(join(bin, 'conflict'), '');
      try {
        await assert.rejects(
          async () =>
            execute(backend, 'github.update_branch', { repo: 'alpha', pr: 7, head: HEAD }, { ownerApproved: true }),
          (e: Error) => /gh failed: .*merge conflict/.test(e.message) && !/new head/.test(e.message),
        );
      } finally {
        rmSync(join(bin, 'conflict'));
      }
    },
  );
});

describe('github.rerun_failed (review change 4)', () => {
  const run = (id: number, over: Record<string, unknown> = {}) => ({
    id,
    head_sha: HEAD,
    event: 'pull_request',
    status: 'completed',
    conclusion: 'failure',
    head_branch: 'feature/invented',
    head_repository: { full_name: 'voidbrain/alpha' },
    pull_requests: [{ number: 7 }],
    ...over,
  });
  const runs = [
    run(1),
    run(2, { event: 'push' }),
    run(3, { conclusion: 'success' }),
    run(4, { status: 'in_progress', conclusion: null }),
    run(5, { event: 'workflow_run' }),
    run(6, { event: 'push', head_branch: 'v1.0.0', pull_requests: [] }),
    run(7, { event: 'pull_request_target' }),
    run(8, { head_repository: { full_name: 'someone/alpha' } }),
    run(9, { pull_requests: [{ number: 8 }] }),
    run(10, { head_sha: MOVED }),
    run(11, { conclusion: 'timed_out' }),
    run(12, { conclusion: 'cancelled' }),
  ];
  it('picks only the failed runs of this PR at this head', () => {
    assert.deepEqual(failedRunsFor(runs, { repo: 'alpha', pr: 7, head: HEAD }, 'feature/invented'), [1, 2, 11]);
  });
  it(
    'reruns only their failed jobs',
    { skip: process.platform === 'win32' ? 'the fake gh is a node script; execFile cannot run it on Windows' : false },
    async () => {
      prView();
      writeFileSync(join(bin, 'runs.json'), JSON.stringify({ workflow_runs: runs }));
      clearCalls();
      await execute(backend, 'github.rerun_failed', { repo: 'alpha', pr: 7, head: HEAD }, { ownerApproved: true });
      const all = calls();
      assert.deepEqual(all[1], ['api', `repos/voidbrain/alpha/actions/runs?head_sha=${HEAD}&per_page=100`]);
      assert.deepEqual(
        all.slice(2),
        [1, 2, 11].map((id) => ['api', '-X', 'POST', `repos/voidbrain/alpha/actions/runs/${id}/rerun-failed-jobs`]),
      );
    },
  );
  it(
    'refuses when no failed run of this PR is at this head',
    { skip: process.platform === 'win32' ? 'the fake gh is a node script; execFile cannot run it on Windows' : false },
    async () => {
      writeFileSync(join(bin, 'runs.json'), JSON.stringify({ workflow_runs: [run(5, { event: 'workflow_run' })] }));
      clearCalls();
      await assert.rejects(
        async () =>
          execute(backend, 'github.rerun_failed', { repo: 'alpha', pr: 7, head: HEAD }, { ownerApproved: true }),
        /No failed run/,
      );
      assert.equal(calls().length, 2);
    },
  );
});

describe('the card text (review change 8)', () => {
  const args = { repo: 'alpha', pr: 7, head: HEAD };
  it('names repo#pr, the short head and the effect in words, on the dashboard and on Telegram', () => {
    assert.equal(
      githubCardText('github.update_branch', args, 'en'),
      'alpha#7 at cccccccc: merge the base branch into the PR branch',
    );
    assert.equal(
      githubCardText('github.rerun_failed', args, 'it'),
      'alpha#7 su cccccccc: rilancia i controlli falliti di questo commit',
    );
    assert.equal(githubCardText('memory.edit', args, 'en'), null);
    assert.equal(
      githubCardText('coding.approve_pr', { ...args, jobId: 'job-1' }, 'en'),
      'alpha#7 at cccccccc: approve the PR at this commit',
    );
    // B-632: a card from before names its job only, and shows that as it did.
    assert.equal(githubCardText('coding.approve_pr', { jobId: 'job-1' }, 'en'), null);
    for (const gone of ['repo', 'pr', 'head'])
      assert.equal(githubCardText('github.land_pr', { ...args, [gone]: undefined }, 'it'), null, gone);
    const row = {
      id: 'a1',
      sortie: 'S-0001',
      sortieId: 's1',
      tool: 'github.update_branch',
      args,
      effect: 'write-external',
      pattern: 'orange',
      reason: 'Every call of this tool waits for the owner.',
      expires: Date.now() + 60_000,
      sync: null,
      verdicts: [],
    };
    const [one] = needCards([row], [], 'en');
    assert.ok(one?.kind === 'single');
    assert.equal(one.args, 'alpha#7 at cccccccc: merge the base branch into the PR branch');
    const telegram = card({
      id: 'a1',
      expires: new Date(Date.now() + 60_000).toISOString(),
      decision: null,
      card: {
        sortieId: 's1',
        actionId: 'x1',
        tool: 'github.rerun_failed',
        args,
        effect: 'write-external',
        pattern: 'orange',
        sync: { value: 50, inputs: {} },
        verdicts: [],
        reason: 'Every call of this tool waits for the owner.',
        expires: new Date(Date.now() + 60_000).toISOString(),
      },
    });
    assert.match(telegram.text, /github\.rerun_failed: alpha#7 at cccccccc: rerun the failed checks of this commit/);
  });
});

describe('a fresh PR read when a card is proposed (review change 2)', () => {
  it('skips the 30 s cache, so a repository that left the solution is refused at once', async () => {
    let solution = ['alpha'];
    let now = 1_000_000;
    const reader = new PrStateReader(
      () =>
        JSON.stringify({
          state: 'OPEN',
          isDraft: false,
          isCrossRepository: false,
          headRefOid: HEAD,
          baseRefName: 'main',
        }),
      () => now,
    );
    const where = { allowlist: () => ['alpha'], solution: async () => solution };
    assert.equal((await reader.read('alpha', 7, where)).state, 'ready');
    solution = [];
    now += 5_000;
    assert.equal((await reader.read('alpha', 7, where)).state, 'ready', 'the cached read for the buttons');
    await assert.rejects(reader.read('alpha', 7, where, { fresh: true }), /not a repository of the solution/);
  });
});

async function fakeModel(script: string[]) {
  const s = createServer((req, res) => {
    let raw = '';
    req
      .on('data', (c) => (raw += c))
      .on('end', () => {
        const r = JSON.parse(raw) as { model: string; messages: { content: string }[] };
        const out = r.messages[0]!.content.startsWith('You are Casper')
          ? '{"vote":"approve","reason":"Matches.","confidence":0.9}'
          : (script.shift() ?? '{"reply":"ok"}');
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ model: r.model, choices: [{ message: { content: out }, finish_reason: 'stop' }] }));
      });
  });
  await new Promise<void>((d) => s.listen(0, '127.0.0.1', d));
  return {
    url: `http://127.0.0.1:${(s.address() as { port: number }).port}/v1`,
    close: () =>
      new Promise<void>((d) => {
        s.close(() => d());
        s.closeAllConnections();
      }),
  };
}

describe('the gate (review changes 1, 2 and 7): checked when proposed, no card on a refusal', () => {
  type Graph = Awaited<ReturnType<import('../src/runtime.ts').Runtime['liveIndexGraph']>>;
  const graph = (repos: string[]) => ({ state: 'ready', graph: { repos: repos.map((id) => ({ id })) } }) as Graph;

  it(
    'through runtime.act: outside the solution, the index down or a new head refuse; a good target makes a card',
    {
      skip: process.platform === 'win32' ? 'the fake gh is a node script; execFile cannot run it on Windows' : false,
      timeout: 60_000,
    },
    async () => {
      const f = await fakeModel([]);
      writeConfig({ models: { local: { baseUrl: f.url, model: 'm' }, roles: { misato: { route: 'local' } } } });
      const { Runtime } = await import('../src/runtime.ts');
      const r = new Runtime(join(home, 'nerv.sqlite'), undefined, home);
      await r.ready();
      let index: () => Promise<Graph> = async () => graph(['alpha']);
      r.liveIndexGraph = () => index();
      const act = (tool: string, args: Record<string, unknown>) => r.act({ request: 'update it', tool, args });
      const refused = async (p: Promise<unknown>, why: RegExp) =>
        assert.rejects(
          p,
          (e: unknown) => e instanceof RpcFault && e.code === REFUSED_BEFORE_GATE && why.test(e.message),
        );
      try {
        prView();
        const good = await act('github.update_branch', { repo: 'alpha', pr: 7, head: HEAD });
        assert.equal(good.outcome, 'approval');
        assert.ok(good.approvalId);
        // The repository leaves the graph within 30 s: the next proposal reads afresh and is refused.
        index = async () => graph(['beta']);
        await refused(
          act('github.rerun_failed', { repo: 'alpha', pr: 7, head: HEAD }),
          /not a repository of the solution/,
        );
        index = async () => ({ state: 'failed', reason: 'the live index is down' }) as Graph;
        await refused(act('github.update_branch', { repo: 'alpha', pr: 7, head: HEAD }), /live index is down/);
        index = async () => graph(['alpha']);
        prView({ headRefOid: MOVED });
        await refused(act('github.update_branch', { repo: 'alpha', pr: 7, head: HEAD }), /new head/);
        prView({ state: 'MERGED' });
        await refused(act('github.update_branch', { repo: 'alpha', pr: 7, head: HEAD }), /merged/);
        prView();
        await refused(act('github.update_branch', { repo: 'alpha', pr: '7', head: HEAD }), /pr must be/);
        // B-632: approving a job's PR has the same checks.
        const approve = { repo: 'alpha', pr: 7, head: HEAD, jobId: 'job-1' };
        assert.equal((await act('coding.approve_pr', approve)).outcome, 'approval');
        await refused(act('coding.approve_pr', { ...approve, head: MOVED }), /new head/);
        await refused(act('coding.approve_pr', { jobId: 'job-1' }), /Repository/);
        const waiting = await r.approvals(20);
        assert.equal(waiting.length, 2, 'only the good proposals made a card');
      } finally {
        await r.close();
        await f.close();
      }
    },
  );

  it('a Misato-planned step outside the solution is refused before any card', { timeout: 60_000 }, async () => {
    const f = await fakeModel([
      JSON.stringify({ action: { tool: 'github.update_branch', args: { repo: 'alpha', pr: 7, head: HEAD } } }),
      '{"reply":"Refused."}',
    ]);
    writeConfig({ models: { local: { baseUrl: f.url, model: 'm' }, roles: { misato: { route: 'local' } } } });
    const { Runtime } = await import('../src/runtime.ts');
    const r = new Runtime(join(home, 'nerv-misato.sqlite'), undefined, home);
    await r.ready();
    r.liveIndexGraph = async () => graph(['beta']);
    try {
      prView();
      const out = await r.chat('aggiorna la PR 7 di alpha da main');
      assert.equal(out.steps[0]?.tool, 'github.update_branch');
      assert.equal(out.steps[0]?.outcome, 'invalid');
      assert.equal(out.waiting.length, 0);
      assert.equal((await r.approvals(20)).length, 0);
    } finally {
      await r.close();
      await f.close();
    }
  });
});

describe('Land and Add to train re-check the PR when they run (review of #1559)', () => {
  const skip = process.platform === 'win32' ? 'the fake gh is a node script; execFile cannot run it on Windows' : false;
  const requests: unknown[] = [];
  const withLander = {
    home,
    lander: {
      request: (target: unknown, mode: string) => {
        requests.push([target, mode]);
        return { repo: 'alpha', pr: 7, head: HEAD, state: 'waiting' };
      },
    },
  } as unknown as ReminderBackend;
  it('a PR on another base is refused before the lander', { skip }, async () => {
    prView({ baseRefName: 'develop' });
    requests.length = 0;
    try {
      for (const tool of ['github.land_pr', 'github.train_add'])
        await assert.rejects(
          async () => execute(withLander, tool, { repo: 'alpha', pr: 7, head: HEAD }, { ownerApproved: true }),
          /targets develop, not main/,
        );
      assert.equal(requests.length, 0);
    } finally {
      prView();
    }
  });
  it('a PR on the default branch at the card head goes to the lander', { skip }, async () => {
    requests.length = 0;
    await execute(withLander, 'github.land_pr', { repo: 'alpha', pr: 7, head: HEAD }, { ownerApproved: true });
    assert.deepEqual(requests, [[{ repo: 'alpha', pr: 7, head: HEAD }, 'one']]);
  });
});
