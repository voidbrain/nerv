// F-232-T01: the join of an Antigravity queue step: queue.startStep on an approved card, runnerAgent, the store's own
// coding job runner and the real agy adapter, with a fake agy on PATH that commits in its worktree and prints agy's
// stream-json. The job ends completed with its usage, and its queue row ended. Invented repository and text only.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { after, describe, it } from 'node:test';
import { batchBrief } from '../src/batch-brief.ts';
import { QUEUE_PROMPT, type StartBatchCard } from '../src/queue-start.ts';
import { Store } from '../src/store.ts';

const roots: string[] = [];
const path = process.env.PATH;
after(() => {
  process.env.PATH = path;
  roots.forEach((r) => rmSync(r, { recursive: true, force: true }));
});

const STEP = 'alpha:F-001-T01';

/** agy's print-mode stream: init, a step with its usage, then the result with the run's summed usage. */
const STREAM = [
  { event: 'init', conversation_id: 'conv-1', init: { model: 'gemini-4-neon-medium' } },
  { event: 'step_update', step_update: { conversation_id: 'conv-1', state: 'DONE', text_delta: 'Bumped a.txt.' } },
  {
    event: 'result',
    result: {
      conversation_id: 'conv-1',
      status: 'SUCCESS',
      response: 'Bumped a.txt and committed.',
      usage: { input_tokens: 1000, output_tokens: 200, thinking_tokens: 50, cache_read_tokens: 3000 },
    },
  },
]
  .map((l) => JSON.stringify(l))
  .join('\n');

function fakeAgy(dir: string): string {
  const record = join(dir, 'record.json');
  writeFileSync(
    join(dir, 'agy'),
    `#!/usr/bin/env node
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
fs.writeFileSync(${JSON.stringify(record)}, JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd(), env: process.env }));
fs.writeFileSync('a.txt', '2\\n');
const git = (...a) => execFileSync('git', ['-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...a]);
git('add', 'a.txt');
git('commit', '-qm', 'F-001-T01: bump a.txt');
process.stdout.write(${JSON.stringify(STREAM)} + '\\n');
`,
  );
  chmodSync(join(dir, 'agy'), 0o755);
  return record;
}

describe('F-232-T01 an Antigravity queue step runs on agy', { skip: process.platform === 'win32' }, () => {
  it('starts a coding job in its worktree with agy, ends completed with its usage, and ends the queue row', async () => {
    const home = mkdtempSync(join(tmpdir(), 'nerv-f232-join-'));
    roots.push(home);
    const bin = join(home, 'bin');
    mkdirSync(bin);
    const record = fakeAgy(bin);
    process.env.PATH = [bin, path].join(delimiter);
    const repo = join(home, 'repos', 'alpha');
    mkdirSync(repo, { recursive: true });
    execFileSync('git', ['init', '-q', '-b', 'main', repo]);
    writeFileSync(join(repo, 'a.txt'), '1\n');
    execFileSync('git', ['-C', repo, 'add', '.']);
    execFileSync('git', ['-C', repo, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'commit', '-qm', 'a']);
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
    store.forecastSettings().save({ queues: 1 });
    const q = store.queues();
    const b = q.freeze(1, [STEP]);
    const card: StartBatchCard = {
      queue: 1,
      batch: b.batch,
      frozen: b.frozen,
      template: QUEUE_PROMPT,
      brief: batchBrief(b),
      steps: [{ step: STEP, repo: 'alpha', runner: 'antigravity', model: 'gemini-4-neon-medium' }],
    };
    const grant = q.grants.propose(1, b.batch, b.frozen, card.steps)!;
    const sortieId = store.ledger.openSortie('owner', 'Q-01, batch 1', 'trusted');
    const res = store.runAction(sortieId, { tool: 'queue.start_batch', args: { ...card }, stage: 'production' });
    q.grants.setApproval(1, b.batch, grant.round, res.approvalId!);
    assert.equal(store.decide(res.approvalId!, 'approve', 'owner').error, undefined);

    const out = store.queueStartStep({ queue: 1, batch: b.batch, step: STEP, approval: res.approvalId! });
    assert.equal(out.state, 'running', JSON.stringify(out));
    const jobId = (out as { jobId: string }).jobId;
    const done = await store.codingJobs!.settled(jobId);

    assert.equal(done?.status, 'completed', JSON.stringify(done));
    assert.equal(done?.testResult.passed, true);
    assert.equal(done?.testResult.summary, 'Bumped a.txt and committed.');
    // Input, output and cache reads, as a Claude job counts them; a subscription run has no dollar cost.
    assert.deepEqual(done?.spend, { tokens: 4200, costUsd: 0 });
    const job = store.codingJobs!.list().find((j) => j.jobId === jobId)!;
    assert.deepEqual([job.agent, job.model, job.state], ['antigravity', 'gemini-4-neon-medium', 'completed']);
    assert.deepEqual(
      q.grants.jobs(1, 1).map((j) => [j.step, j.runner, j.state]),
      [[STEP, 'antigravity', 'ended']],
    );

    const ran = JSON.parse(readFileSync(record, 'utf8')) as {
      argv: string[];
      cwd: string;
      env: Record<string, string>;
    };
    assert.equal(realpathSync(ran.cwd), realpathSync(done!.worktreePath));
    assert.match(ran.cwd, /alpha\.worktrees/);
    assert.deepEqual(ran.argv.slice(2, 5), ['--output-format', 'stream-json', '--sandbox']);
    assert.equal(ran.argv[ran.argv.indexOf('--model') + 1], 'gemini-4-neon-medium');
    assert.match(ran.argv[1]!, /Work on backlog step F-001-T01 in alpha/);
    // B-392: the job's objects in its own folder, adopted by NERV onto the job branch.
    assert.match(ran.env.GIT_OBJECT_DIRECTORY ?? '', /worktrees/);
    assert.equal(
      execFileSync('git', ['-C', repo, 'log', '-1', '--format=%s', done!.branch], { encoding: 'utf8' }).trim(),
      'F-001-T01: bump a.txt',
    );
  });
});
