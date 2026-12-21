import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, realpathSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { CodingJobs } from '../src/coding-job-runner.ts';
import { parseAgentOutput } from '../src/coding-agents.ts';
import { beginUsage, finishUsage } from '../src/coding-usage.ts';
import { Store } from '../src/store.ts';

const dirs: string[] = [];
const stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) s.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const scratch = () => {
  // The ledger refuses a path with a link in it (macOS /tmp is one), so the folder is made under the real temp path.
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'nerv-coding-usage-'));
  dirs.push(root);
  return root;
};
// The harness ledger refuses Windows by design (tools/work-usage.mjs `directory()`: folder 0700 and file 0600 cannot be
// verified there), so no store is ever written on Windows: the tests that read a store run on POSIX only, and the
// Windows case asserts the job runs on, unrecorded.
const windows = process.platform === 'win32';
const posixOnly = { skip: windows && 'the ledger refuses Windows by design' };
const names = (dir: string) => readdirSync(dir).sort();
interface Row {
  id: string;
  job: string;
  repository: string;
  item: string;
  task: string;
  agent: string;
  model: string | null;
  activity: string;
  coverage?: string;
  outcome?: string;
  usage: { source: string; eventId: string; inputTokens: number; cacheReadTokens: number };
}
const rows = (dir: string) => names(dir).map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')) as Row);
const delta = (over: Record<string, number | null> = {}) => ({
  inputTokens: 5000,
  outputTokens: 300,
  cacheReadTokens: 4000,
  cacheWriteTokens: 500,
  reasoningTokens: null,
  ...over,
});
const meta = {
  runId: 'run-1',
  repository: 'sample',
  stepId: 'F-090-T07',
  agent: 'claude',
  activity: 'coding',
} as const;

describe('F-166-T27 the usage ledger of a coding job (an invented store in a throwaway folder)', () => {
  it('writes the job, one event per delta and a finished row, privately', posixOnly, async () => {
    const store = join(scratch(), 'usage-store');
    const job = await beginUsage(store, { ...meta, model: 'claude-sonnet-5-5' });
    assert.ok(job);
    await finishUsage(job, [delta(), delta({ outputTokens: 10 })], 'done');
    const jobs = rows(join(store, 'jobs'));
    const started = jobs.find((j) => !('coverage' in j))!;
    assert.equal(started.repository, 'sample');
    assert.equal(started.item, 'F-090');
    assert.equal(started.task, 'F-090-T07');
    assert.equal(started.agent, 'claude');
    assert.equal(started.model, 'claude-sonnet-5-5');
    assert.equal(started.activity, 'coding');
    assert.equal(jobs.find((j) => j.coverage)?.coverage, 'complete');
    assert.equal(jobs.find((j) => j.coverage)?.outcome, 'done');
    const events = rows(join(store, 'events'));
    assert.equal(events.length, 2);
    assert.deepEqual(events.map((e) => e.usage.eventId).sort(), ['run-1:0', 'run-1:1']);
    assert.equal(events[0]!.job, started.id);
    assert.equal(events[0]!.usage.source, 'nerv-coding-job');
    assert.equal(events[0]!.usage.inputTokens, 5000);
    assert.equal(events[0]!.usage.cacheReadTokens, 4000);
    assert.equal(statSync(join(store, 'events')).mode & 0o077, 0, 'private folder');
    for (const f of names(join(store, 'events')))
      assert.equal(statSync(join(store, 'events', f)).mode & 0o077, 0, 'private file');
  });

  it(
    'a job whose agent reports no usage records no event and coverage unavailable, never a zero',
    posixOnly,
    async () => {
      const store = join(scratch(), 'usage-store');
      const job = await beginUsage(store, { ...meta, agent: 'codex' });
      await finishUsage(job, undefined, 'done');
      assert.equal(rows(join(store, 'jobs')).find((j) => j.coverage)?.coverage, 'unavailable');
      assert.deepEqual(names(join(store, 'events')), []);
    },
  );

  it(
    'an unfinished or failed run records partial coverage, and no ledger is the same as no job',
    posixOnly,
    async () => {
      const store = join(scratch(), 'usage-store');
      const job = await beginUsage(store, { ...meta, stepId: undefined });
      assert.equal(rows(join(store, 'jobs'))[0]!.item, 'unallocated');
      await finishUsage(job, [delta()], 'failed');
      const done = rows(join(store, 'jobs')).find((j) => j.coverage)!;
      assert.equal(done.coverage, 'partial');
      assert.equal(done.outcome, 'failed');
      await finishUsage(job, [delta()], 'failed'); // a job finishes once
      assert.equal(rows(join(store, 'events')).length, 1);
      await finishUsage(undefined, [delta()], 'done');
    },
  );

  it('on Windows the ledger refuses the store: no job, no throw', { skip: !windows }, async () => {
    const store = join(scratch(), 'usage-store');
    assert.equal(await beginUsage(store, meta), undefined);
  });

  it('a store that cannot be written is caught: no job, no throw', async () => {
    const root = scratch();
    writeFileSync(join(root, 'file'), 'x');
    assert.equal(await beginUsage(join(root, 'file', 'store'), meta), undefined);
  });

  it("parseAgentOutput hands Claude's result usage and each Codex turn on as deltas", () => {
    const claude = parseAgentOutput(
      'claude',
      JSON.stringify({
        result: 'ok',
        usage: { input_tokens: 10, output_tokens: 3, cache_read_input_tokens: 40, cache_creation_input_tokens: 5 },
      }),
    );
    assert.deepEqual(claude.usage, [
      { inputTokens: 55, outputTokens: 3, cacheReadTokens: 40, cacheWriteTokens: 5, reasoningTokens: null },
    ]);
    const codex = parseAgentOutput(
      'codex',
      [
        JSON.stringify({
          type: 'turn.completed',
          usage: { input_tokens: 100, cached_input_tokens: 60, output_tokens: 7 },
        }),
        JSON.stringify({
          type: 'turn.completed',
          usage: { input_tokens: 50, output_tokens: 2, reasoning_output_tokens: 1 },
        }),
      ].join('\n'),
    );
    assert.equal(codex.usage?.length, 2);
    assert.equal(codex.usage?.[0]?.inputTokens, 100);
    assert.equal(codex.usage?.[0]?.cacheReadTokens, 60);
    assert.equal(parseAgentOutput('claude', JSON.stringify({ result: 'ok' })).usage, undefined);
  });
});

describe('F-166-T27 CodingJobs write their usage when a job ends', () => {
  it('a finished Claude job lands one job, its event and a finished row; a failing store changes nothing', async () => {
    const root = scratch();
    const repo = join(root, 'sample');
    execFileSync('git', ['init', '-q', '-b', 'main', repo]);
    writeFileSync(join(repo, 'a.txt'), '1\n');
    execFileSync('git', ['-C', repo, 'add', '.']);
    execFileSync('git', ['-C', repo, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'commit', '-qm', 'a']);
    const db = new Store(join(root, 'nerv.db'));
    stores.push(db);
    const usage = join(root, 'usage-store');
    writeFileSync(join(root, 'file'), 'x');
    for (const target of [usage, join(root, 'file', 'store')]) {
      const jobs = new CodingJobs({
        db: db.db,
        allowlist: () => [{ id: 'sample', localPath: repo, defaultBranch: 'main' }],
        runnerFor: () => async () => ({
          testPassed: true,
          testSummary: 'ok',
          tokens: 9800,
          costUsd: 0,
          usage: [delta()],
        }),
        usageStore: () => target,
        notify: () => {},
      } as never);
      const sortie = db.ledger.openSortie('owner', 'x', 'trusted');
      const started = jobs.start({ repoId: 'sample', agent: 'claude', prompt: 'Bump', stepId: 'F-090-T07' }, sortie);
      const res = await jobs.settled(started.jobId);
      assert.equal(res?.status, 'completed');
      assert.equal(res?.testResult.passed, true);
      if (target === usage && !windows) {
        assert.equal(rows(join(usage, 'events'))[0]!.usage.eventId, `${started.jobId}:0`);
        assert.equal(rows(join(usage, 'jobs')).find((j) => j.coverage)?.outcome, 'done');
      }
    }
  });
});
