import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { codingJobArgs, decideApproval, parseCodingJobRequest } from '../src/coding-job-start.ts';
import { Store } from '../src/store.ts';

// F-090-T08: starting a coding job from chat and the CLI. Neutral invented repositories and steps.
const REPOS = ['nerv', 'gauntlet'];

describe('F-090-T08 chat phrases become the same coding.start_job card', () => {
  const start = (text: string, model?: string) => parseCodingJobRequest(text, REPOS, model);

  it('reads Italian and English requests with a step, an agent and a repository', () => {
    assert.deepEqual(start('fai nerv:F-153-T06 con codex'), {
      kind: 'start',
      language: 'it',
      args: codingJobArgs({ repoId: 'nerv', stepId: 'F-153-T06', agent: 'codex' }),
    });
    assert.deepEqual(start('start F-153-T06 in gauntlet with claude'), {
      kind: 'start',
      language: 'en',
      args: codingJobArgs({ repoId: 'gauntlet', stepId: 'F-153-T06', agent: 'claude' }),
    });
    assert.deepEqual(start('avvia F-153-T06 su nerv con opencode modello qwen3-coder:30b'), {
      kind: 'start',
      language: 'it',
      args: codingJobArgs({ repoId: 'nerv', stepId: 'F-153-T06', agent: 'opencode', model: 'qwen3-coder:30b' }),
    });
    // OpenCode with no model named runs on the owner's local model.
    assert.deepEqual(start('fai F-153-T06 su nerv con opencode', 'qwen3:8b'), {
      kind: 'start',
      language: 'it',
      args: codingJobArgs({ repoId: 'nerv', stepId: 'F-153-T06', agent: 'opencode', model: 'qwen3:8b' }),
    });
  });

  it('uses the only allowlisted repository when the phrase names none', () => {
    const only = parseCodingJobRequest('fai F-153-T06 con opencode', ['nerv'], 'qwen3:8b');
    assert.equal(only?.kind, 'start');
    assert.equal(only?.kind === 'start' && only.args.repoId, 'nerv');
  });

  it('asks, never guesses, when the repository, the agent or the local model is missing', () => {
    const noRepo = start('fai F-153-T06 con codex');
    assert.equal(noRepo?.kind, 'ask');
    assert.match(noRepo?.kind === 'ask' ? noRepo.question : '', /nerv, gauntlet/);
    assert.match(noRepo?.kind === 'ask' ? noRepo.question : '', /repository|repo/i);
    const noAgent = start('start F-153-T06 in nerv');
    assert.equal(noAgent?.kind, 'ask');
    assert.match(noAgent?.kind === 'ask' ? noAgent.question : '', /claude, claude-sdk, codex or opencode/);
    const noModel = start('fai F-153-T06 su nerv con opencode');
    assert.equal(noModel?.kind, 'ask');
    assert.match(noModel?.kind === 'ask' ? noModel.question : '', /modello locale/);
    const two = start('fai F-153-T06 e F-153-T07 su nerv con codex');
    assert.equal(two?.kind, 'ask');
  });

  it('leaves other requests to the planner', () => {
    assert.equal(start('ricordami di comprare il pane'), null);
    assert.equal(start('what is F-153-T06 about?'), null);
    assert.equal(start('use codex to explain this'), null);
  });

  it('builds one prompt that names the step and its task file', () => {
    const args = codingJobArgs({ repoId: 'nerv', stepId: 'F-153-T06', agent: 'claude' });
    assert.equal(args.stepId, 'F-153-T06');
    assert.match(args.prompt, /docs\/work\/tasks\/F-153-T06\.json/);
    assert.equal('model' in args, false);
  });
});

describe('F-090-T08 the service runs coding jobs, never the CLI process', () => {
  const dirs: string[] = [];
  afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

  it('nerv approve on a coding.start_job card decides through the service; other cards stay local', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nerv-job-approve-'));
    dirs.push(dir);
    const store = new Store(join(dir, 'nerv.db'));
    try {
      const sortie = store.ledger.openSortie('owner', 'Start a coding job', 'trusted');
      const card = store.runAction(sortie, {
        tool: 'coding.start_job',
        stage: 'production',
        args: codingJobArgs({ repoId: 'nerv', stepId: 'F-153-T06', agent: 'claude' }),
      });
      assert.equal(card.outcome, 'approval');
      const sent: string[] = [];
      const viaService = async (id: string, decision: string) => {
        sent.push(`${id}:${decision}`);
        return { outcome: 'grant', via: 'service' };
      };
      const result = await decideApproval(store, card.approvalId!, 'approve', viaService);
      assert.deepEqual(sent, [`${card.approvalId}:approve`]);
      assert.deepEqual(result, { outcome: 'grant', via: 'service' });
      assert.equal(store.ledger.pendingApprovals().length, 1, 'the CLI process decided nothing itself');

      const other = store.runAction(sortie, {
        tool: 'reminders.add',
        stage: 'production',
        args: { title: 'Pane', due: new Date(Date.now() + 3_600_000).toISOString() },
      });
      if (other.outcome === 'approval') {
        await decideApproval(store, other.approvalId!, 'reject', viaService);
        assert.equal(sent.length, 1, 'only coding jobs go to the service');
      }

      // B-436-T12: one process only sends to GitHub.
      const pr = { repo: 'nerv', pr: 7, head: 'c'.repeat(40) };
      for (const [tool, args] of [
        ['github.update_branch', pr],
        ['github.rerun_failed', pr],
        ['github.land_pr', pr],
        ['github.train_add', pr],
        ['coding.approve_pr', { jobId: 'job-1' }],
        // B-585-T08: the service reads the part and slices it.
        ['fleet.print', { phrase: 'stampa la pinna di Smoke' }],
      ] as const) {
        const own = store.ledger.openSortie('owner', `An invented ${tool}`, 'trusted');
        store.ledger.intake(own, 'tool:gmail.read', 'tainted');
        const { approvalId } = store.runAction(own, { tool, stage: 'production', args });
        await decideApproval(store, approvalId!, 'approve', viaService);
        assert.equal(sent.at(-1), `${approvalId}:approve`, tool);
      }
    } finally {
      store.close();
    }
  });
});

describe('F-090-T08 the join: a chat phrase reaches the brain and comes back as the coding.start_job plan', () => {
  it('plans the card from Italian and English phrases with no model call, and asks when a part is missing', async () => {
    const { ProcessClient } = await import('../src/process-client.ts');
    const { writeFileSync } = await import('node:fs');
    const home = mkdtempSync(join(tmpdir(), 'nerv-job-brain-'));
    // The local model URL points nowhere: a phrase that reached the model would fail, so a plan proves it did not.
    writeFileSync(
      join(home, 'config.json'),
      JSON.stringify({
        models: { local: { baseUrl: 'http://127.0.0.1:9/v1', model: 'qwen3:8b' } },
        codingRepos: [
          { id: 'nerv', localPath: '/tmp/nerv-sample', defaultBranch: 'main' },
          { id: 'gauntlet', localPath: '/tmp/gauntlet-sample', defaultBranch: 'main' },
        ],
      }),
    );
    const brain = new ProcessClient(new URL('../src/brain-process.ts', import.meta.url), [home], 'brain', 8000);
    const step = async (request: string) =>
      ((await brain.call('misato.step', { request, history: [] })) as { value?: { plan?: unknown } }).value?.plan;
    try {
      assert.deepEqual(await step('fai F-153-T06 su nerv con opencode'), {
        action: {
          tool: 'coding.start_job',
          args: codingJobArgs({ repoId: 'nerv', stepId: 'F-153-T06', agent: 'opencode', model: 'qwen3:8b' }),
        },
      });
      assert.deepEqual(await step('start gauntlet:F-153-T06 with codex'), {
        action: {
          tool: 'coding.start_job',
          args: codingJobArgs({ repoId: 'gauntlet', stepId: 'F-153-T06', agent: 'codex' }),
        },
      });
      const asked = (await step('fai F-153-T06 con codex')) as { ask?: string };
      assert.match(asked.ask ?? '', /In quale repository\? Posso usare: nerv, gauntlet\./);
    } finally {
      await brain.close();
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe('B-200 a coding job for a repository outside codingRepos makes no card', () => {
  it('refuses before the card and names the config field; an allowlisted repository still gets its card', async () => {
    const { writeFileSync } = await import('node:fs');
    const home = mkdtempSync(join(tmpdir(), 'nerv-b200-'));
    writeFileSync(
      join(home, 'config.json'),
      JSON.stringify({ codingRepos: [{ id: 'nerv', localPath: '/srv/repos/nerv', defaultBranch: 'main' }] }),
    );
    const store = new Store(join(home, 'nerv.db'), undefined, { home });
    try {
      const proposal = (repoId: string) => ({
        tool: 'coding.start_job',
        stage: 'production' as const,
        args: codingJobArgs({ repoId, stepId: 'F-153-T06', agent: 'codex' }),
      });
      await assert.rejects(store.prepareProposal(proposal('other')), /"other".*codingRepos.*config\.json/);
      assert.deepEqual(await store.prepareProposal(proposal('nerv')), proposal('nerv'));
    } finally {
      store.close();
      rmSync(home, { recursive: true, force: true });
    }
  });
});
