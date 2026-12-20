// B-368-T04 (review): the live path and the header strip. The service lists outside agents through
// Runtime.outsideAgentJobs, on its own connection, not through Store; and the header strip names what each outside
// agent is doing and its PR. Invented data only.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { agentLabel, runningAgents } from '../src/running-agents.ts';
import { Runtime } from '../src/runtime.ts';
import { Store } from '../src/store.ts';
import { databasePath } from '../src/config.ts';

describe('B-368-T04 outside agents on the live path', () => {
  it('Runtime.outsideAgentJobs lists a claim registered in the same database, until it ends', async () => {
    const home = mkdtempSync(join(tmpdir(), 'nerv-outside-runtime-'));
    const store = new Store(databasePath(home));
    const runtime = new Runtime(databasePath(home), undefined, home);
    try {
      assert.deepEqual(runtime.outsideAgentJobs(), []);
      store.outsideAgents().start('beta:F-002-T01', 'reviewing the plan', 7);
      const [job, ...rest] = runtime.outsideAgentJobs();
      assert.equal(rest.length, 0);
      assert.deepEqual(
        [job?.repoId, job?.stepId, job?.state, job?.external, job?.what, job?.pr],
        ['beta', 'F-002-T01', 'running', true, 'reviewing the plan', 7],
      );
      store.outsideAgents().end('beta:F-002-T01');
      assert.deepEqual(runtime.outsideAgentJobs(), []);
    } finally {
      await runtime.close();
      store.close();
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('the header strip names what an outside agent is doing and its PR', () => {
    const agents = runningAgents([
      {
        jobId: 'outside-beta-f-002-t01',
        worktreeJob: 'outside-beta-f-002-t01',
        repoId: 'beta',
        agent: 'external',
        model: null,
        stepId: 'F-002-T01',
        started: '2026-12-20T10:00:00Z',
        state: 'running',
        external: true,
        what: 'reviewing the plan',
        pr: 7,
      },
      {
        jobId: 'j2',
        worktreeJob: 'j2',
        repoId: 'nerv',
        agent: 'claude',
        model: null,
        stepId: 'F-164-T53',
        started: '2026-12-20T10:05:00Z',
        state: 'running',
      },
    ]);
    assert.deepEqual(agents.map(agentLabel), ['Beta F-002-T01: reviewing the plan (#7)', 'NERV F-164-T53']);
  });
});
