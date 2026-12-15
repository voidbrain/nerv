// F-166-T27: a coding job NERV runs records its token counts in the private harness work-usage store, through the
// harness tool run as a child process (the one writer): one job (activity coding), one usage delta per agent report
// (source nerv-coding-job, eventId <run id>:<n>) and one finished row. No usage reported: the job and coverage
// unavailable, never a zero. A store error never changes the job's result. A job a restart left open is finished as
// interrupted. Invented store in a throwaway folder; neutral data; nothing reaches git, nothing is sent.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { parseAgentOutput } from '../src/coding-agents.ts';
import { CodingJobs } from '../src/coding-job-runner.ts';
import type { CodingJobAgentOutput } from '../src/coding-job.ts';
import { CodingUsageLedger } from '../src/coding-usage.ts';
import { readReviewTokens } from '../src/review-tokens.ts';
import { Store } from '../src/store.ts';

const dirs: string[] = [];
const stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) s.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
// macOS tmpdir is behind a link; the harness tool refuses a store with a linked ancestor.
const temp = (prefix: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  dirs.push(d);
  return d;
};
// The harness work-usage tool refuses a store on Windows (it cannot verify private file modes there).
const noStore = process.platform === 'win32' ? 'the work-usage store refuses Windows' : false;
const readAll = (dir: string, match: (f: string) => boolean) =>
  readdirSync(dir)
    .filter(match)
    .map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')) as Record<string, unknown>);

function setup(output: CodingJobAgentOutput, usageStore: string) {
  const root = temp('nerv-coding-usage-');
  const repo = join(root, 'sample');
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  writeFileSync(join(repo, 'a.txt'), '1\n');
  execFileSync('git', ['-C', repo, 'add', '.']);
  execFileSync('git', ['-C', repo, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'commit', '-qm', 'a']);
  const store = new Store(join(root, 'nerv.db'));
  stores.push(store);
  const notes: string[] = [];
  const logs: string[] = [];
  store.codingJobs = new CodingJobs({
    db: store.db,
    allowlist: () => [{ id: 'sample', localPath: repo, defaultBranch: 'main' }],
    runnerFor: () => async () => output,
    notify: (m) => notes.push(m),
    usage: new CodingUsageLedger({ db: store.db, store: usageStore, log: (m) => logs.push(m) }),
  });
  const sortie = store.ledger.openSortie('owner', 'usage', 'trusted');
  return { store, notes, logs, sortie };
}

const claudeUsage = {
  inputTokens: 1500,
  outputTokens: 300,
  cacheReadTokens: 1000,
  cacheWriteTokens: 200,
  reasoningTokens: null,
};

describe('F-166-T27 coding jobs record their token counts in the work-usage store', () => {
  it('reads one usage delta from Claude (input with its cache counts) and one per Codex turn; none is none', () => {
    const claude = parseAgentOutput(
      'claude',
      JSON.stringify({
        type: 'result',
        result: 'ok',
        usage: {
          input_tokens: 300,
          output_tokens: 300,
          cache_read_input_tokens: 1000,
          cache_creation_input_tokens: 200,
        },
      }),
    );
    assert.deepEqual(claude.usage, [claudeUsage]);
    assert.deepEqual(parseAgentOutput('claude', JSON.stringify({ type: 'result', result: 'ok' })).usage, []);
    const codex = parseAgentOutput(
      'codex',
      [
        { type: 'turn.completed', usage: { input_tokens: 10, cached_input_tokens: 4, output_tokens: 5 } },
        { type: 'turn.completed', usage: { input_tokens: 7, output_tokens: 3, reasoning_output_tokens: 1 } },
      ]
        .map((l) => JSON.stringify(l))
        .join('\n'),
    );
    assert.deepEqual(codex.usage, [
      { inputTokens: 10, outputTokens: 5, cacheReadTokens: 4, cacheWriteTokens: null, reasoningTokens: null },
      { inputTokens: 7, outputTokens: 3, cacheReadTokens: null, cacheWriteTokens: null, reasoningTokens: 1 },
    ]);
    assert.deepEqual(parseAgentOutput('opencode', 'done').usage, []);
  });

  it(
    'a finished job writes its job (activity coding), its usage events and a complete finished row',
    { skip: noStore },
    async () => {
      const usageStore = temp('nerv-usage-store-');
      const codexTurns = [
        claudeUsage,
        { ...claudeUsage, inputTokens: 100, outputTokens: 50, cacheReadTokens: 0, cacheWriteTokens: 0 },
      ];
      const { store, notes, logs, sortie } = setup(
        { testPassed: true, testSummary: 'ok', tokens: 9, costUsd: 0, usage: codexTurns },
        usageStore,
      );
      const { jobId } = store.codingJobs!.start(
        { repoId: 'sample', agent: 'codex', model: 'gpt-5-codex', prompt: 'Bump a.txt', stepId: 'F-166-T27' },
        sortie,
      );
      const res = await store.codingJobs!.settled(jobId);
      assert.equal(res?.status, 'completed');
      assert.deepEqual(logs, []);
      const jobs = readAll(join(usageStore, 'jobs'), (f) => /^[a-f0-9-]{36}\.json$/.test(f));
      assert.equal(jobs.length, 1);
      assert.deepEqual(
        { ...jobs[0], id: undefined, started: undefined },
        {
          version: 1,
          id: undefined,
          repository: 'sample',
          item: 'F-166',
          task: 'F-166-T27',
          parent: null,
          agent: 'codex',
          model: 'gpt-5-codex',
          activity: 'coding',
          started: undefined,
        },
      );
      const events = readAll(join(usageStore, 'events'), () => true).sort((a, b) =>
        String((a.usage as { eventId: string }).eventId).localeCompare((b.usage as { eventId: string }).eventId),
      );
      assert.deepEqual(
        events,
        codexTurns.map((u, i) => ({
          job: jobs[0]!.id,
          usage: {
            version: 1,
            kind: 'delta',
            source: 'nerv-coding-job',
            eventId: `${jobId}:${i + 1}`,
            activity: 'coding',
            provider: 'openai',
            model: 'gpt-5-codex',
            ...u,
          },
        })),
      );
      const [finished] = readAll(join(usageStore, 'jobs'), (f) => f.endsWith('.finished.json'));
      assert.equal(finished!.coverage, 'complete');
      assert.equal(finished!.outcome, 'done');
      // Tokens per session reads the build job too, by activity (owner 2026-12-14).
      assert.deepEqual(readReviewTokens(usageStore), [
        { repo: 'sample', activity: 'coding', started: jobs[0]!.started, tokens: 1950 },
      ]);
      assert.match(notes[0]!, /completed/);
    },
  );

  it(
    'a job whose agent reports no usage writes the job and coverage unavailable, never a zero',
    { skip: noStore },
    async () => {
      const usageStore = temp('nerv-usage-store-');
      const { store, sortie } = setup({ testPassed: true, testSummary: 'ok', tokens: 0, costUsd: 0 }, usageStore);
      const { jobId } = store.codingJobs!.start({ repoId: 'sample', agent: 'claude', prompt: 'x' }, sortie);
      await store.codingJobs!.settled(jobId);
      const jobs = readAll(join(usageStore, 'jobs'), (f) => /^[a-f0-9-]{36}\.json$/.test(f));
      assert.equal(jobs.length, 1);
      assert.equal(jobs[0]!.item, 'unallocated');
      assert.deepEqual(readdirSync(join(usageStore, 'events')), []);
      const [finished] = readAll(join(usageStore, 'jobs'), (f) => f.endsWith('.finished.json'));
      assert.equal(finished!.coverage, 'unavailable');
      assert.deepEqual(readReviewTokens(usageStore), []);
    },
  );

  it('a store error is logged and never changes the job result', async () => {
    // A store inside a git checkout: the harness tool refuses it.
    const root = temp('nerv-usage-checkout-');
    execFileSync('git', ['init', '-q', root]);
    const { store, notes, logs, sortie } = setup(
      { testPassed: true, testSummary: 'ok', tokens: 9, costUsd: 0, usage: [claudeUsage] },
      join(root, 'store'),
    );
    const { jobId } = store.codingJobs!.start({ repoId: 'sample', agent: 'claude', prompt: 'x' }, sortie);
    const res = await store.codingJobs!.settled(jobId);
    assert.equal(res?.status, 'completed');
    assert.equal(res?.testResult.passed, true);
    assert.match(notes[0]!, /completed/);
    assert.equal(logs.length, 1);
    assert.match(logs[0]!, /work-usage.*outside the checkout/);
  });

  it('a job a restart left open is finished as interrupted, with coverage unavailable', { skip: noStore }, async () => {
    const usageStore = temp('nerv-usage-store-');
    const db = new DatabaseSync(':memory:');
    try {
      const first = new CodingUsageLedger({ db, store: usageStore, log: () => {} });
      await first.start('job-left1', { repository: 'sample', agent: 'claude' });
      assert.deepEqual(
        readAll(join(usageStore, 'jobs'), (f) => f.endsWith('.finished.json')),
        [],
      );
      const after = new CodingUsageLedger({ db, store: usageStore, log: () => {} });
      await after.recovered;
      const [finished] = readAll(join(usageStore, 'jobs'), (f) => f.endsWith('.finished.json'));
      assert.equal(finished!.outcome, 'interrupted');
      assert.equal(finished!.coverage, 'unavailable');
    } finally {
      db.close();
    }
  });
});
