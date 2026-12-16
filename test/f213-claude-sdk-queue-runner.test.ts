// F-213-T04 (owner 2026-12-14: "but no claude api runner?"): claude-sdk is a queue runner. The Workshop's Runner ▸
// lists RUNNERS; its runner PR writes the step file; a queue's card takes the step's runner; queue.startStep starts a
// claude-sdk coding job (the API credit's runner, its cost caps; a fake agent here, never the real API). Invented data.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import type { CodingJobAgentRunner } from '../src/coding-job.ts';
import { batchBrief } from '../src/batch-brief.ts';
import { SDK_MODELS } from '../src/cloud-models.ts';
import type { ChoiceCandidate, LedgerRow } from '../src/pilot-model-choice.ts';
import { DEFAULT_QUEUE_RUNNER, RUNNERS, runnerAgent, runnerModels, stepRunner } from '../src/queue-runs.ts';
import { QUEUE_PROMPT, type StartBatchCard } from '../src/queue-start.ts';
import { parseRunnerPrRequest, suggestRunners, withRunner } from '../src/step-runner.ts';
import { Store } from '../src/store.ts';

const roots: string[] = [];
after(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })));

const STEP = 'alpha:F-001-T01';

describe('F-213-T04 claude-sdk as a queue runner', () => {
  it('Runner ▸ offers it, with Sonnet (its default) and Haiku, and it starts a claude-sdk job', () => {
    assert.ok((RUNNERS as readonly string[]).includes('claude-sdk'));
    assert.deepEqual(runnerModels('claude-sdk'), ['default', ...SDK_MODELS]);
    assert.equal(runnerAgent('claude-sdk'), 'claude-sdk');
  });

  it('Suggest runner names it for a Sonnet or Haiku winner once the API-credit key is set, else claude', () => {
    const sonnet: ChoiceCandidate = {
      model: 'claude-sonnet-5-5',
      route: 'cloud',
      digest: 'claude-sonnet-5-5',
      price: { model: 'claude-sonnet-5-5', route: 'cloud', input: 3, output: 15 } as ChoiceCandidate['price'],
    };
    const entries: LedgerRow[] = Array.from({ length: 10 }, () => ({
      pack: 'coding',
      status: 'passed',
      finished: '2026-12-10T08:00:00.000Z',
      modelDigest: 'claude-sonnet-5-5',
    }));
    const input = { candidates: [sonnet], entries, threshold: 0.9, maxAgeDays: 30, now: '2026-12-13T10:00:00.000Z' };
    const withCredit = suggestRunners([STEP], { ...input, apiCredit: true });
    assert.ok(withCredit.ok);
    assert.equal(withCredit.runners[0]!.runner, 'claude-sdk');
    const without = suggestRunners([STEP], input);
    assert.ok(without.ok);
    assert.equal(without.runners[0]!.runner, 'claude');
  });

  // A real coding job in a git worktree, as F-185-T04's queue.startStep join: not on Windows.
  it(
    'the join: Runner ▸ → runner PR → the queue card → queue.startStep runs a claude-sdk job on the API credit',
    { skip: process.platform === 'win32' },
    async () => {
      // Runner ▸ asks for a runner PR; the PR writes the step file.
      const request = parseRunnerPrRequest({ runners: [{ ref: STEP, runner: 'claude-sdk' }] });
      const file = withRunner(
        JSON.stringify({ id: 'F-001-T01', status: 'planned', title: 'Paint the shed' }, null, 2) + '\n',
        request.runners[0]!.runner,
      );
      const written = (JSON.parse(file) as { runner: string }).runner;
      assert.equal(written, 'claude-sdk');
      // The queue's card takes the step's runner over the default.
      const choice = stepRunner(written, null, DEFAULT_QUEUE_RUNNER);
      assert.deepEqual(choice, { runner: 'claude-sdk', model: 'default' });

      const home = mkdtempSync(join(tmpdir(), 'nerv-f213t04-'));
      roots.push(home);
      const repo = join(home, 'repos', 'alpha');
      mkdirSync(repo, { recursive: true });
      execFileSync('git', ['init', '-q', '-b', 'main', repo]);
      writeFileSync(join(repo, 'a.txt'), '1\n');
      execFileSync('git', ['-C', repo, 'add', '.']);
      execFileSync('git', [
        '-C',
        repo,
        '-c',
        'user.email=t@example.invalid',
        '-c',
        'user.name=t',
        'commit',
        '-qm',
        'a',
      ]);
      writeFileSync(
        join(home, 'config.json'),
        JSON.stringify({
          port: 4317,
          language: 'en',
          timeZone: 'Europe/Rome',
          codingRepos: [{ id: 'alpha', localPath: repo, defaultBranch: 'main' }],
        }),
      );
      const store = new Store(join(home, 'nerv.db'), undefined, { home });
      const ran: { agent: string; model: string | undefined }[] = [];
      store.codingAgentRunner =
        (agent, model): CodingJobAgentRunner =>
        async () => {
          ran.push({ agent, model });
          return { testPassed: true, testSummary: 'invented: ok', tokens: 1, costUsd: 0.01 };
        };
      store.forecastSettings().save({ queues: 1 });
      const q = store.queues();
      const b = q.freeze(1, [STEP]);
      const card: StartBatchCard = {
        queue: 1,
        batch: b.batch,
        frozen: b.frozen,
        template: QUEUE_PROMPT,
        // F-185-T30 (requirement changed): the card carries the batch's brief, which approval checks.
        brief: batchBrief(b),
        steps: [{ step: STEP, repo: 'alpha', ...choice }],
      };
      const grant = q.grants.propose(1, b.batch, b.frozen, card.steps)!;
      const sortieId = store.ledger.openSortie('owner', 'Queue A, batch 1', 'trusted');
      const res = store.runAction(sortieId, { tool: 'queue.start_batch', args: { ...card }, stage: 'production' });
      q.grants.setApproval(1, b.batch, grant.round, res.approvalId!);
      assert.equal(store.decide(res.approvalId!, 'approve', 'owner').error, undefined);
      const out = store.queueStartStep({ queue: 1, batch: b.batch, step: STEP, approval: res.approvalId! });
      assert.equal(out.state, 'running');
      const jobId = (out as { jobId: string }).jobId;
      await store.codingJobs!.settled(jobId);
      assert.deepEqual(
        ran,
        [{ agent: 'claude-sdk', model: SDK_MODELS[0] }],
        '"default" is Sonnet, the job’s own default',
      );
      const job = store.codingJobs!.list().find((j) => j.jobId === jobId);
      assert.equal(job?.billing, 'api-credit');
      assert.equal(q.grants.jobs(1, 1)[0]!.runner, 'claude-sdk');
      store.close();
    },
  );
});
