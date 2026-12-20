// B-368-T04: any agent outside NERV (a coordinator subagent, a session on another machine) registers itself with
// `nerv agent start --step REPO:ID --what WORDS [--pr N]` and shows read-only in the coding jobs list and the header
// strip until `nerv agent end`; a claim with no heartbeat for 30 minutes ends on its own. A test across the command,
// the store and the job view's list. Invented data only.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { runningAgents } from '../src/running-agents.ts';
import { Store } from '../src/store.ts';
import { databasePath } from '../src/config.ts';
import { makeServer } from '../src/server.ts';
import type { CodingJobSummary } from '../src/coding-job-output.ts';

const cliIn =
  (home: string) =>
  (...args: string[]) =>
    new Promise<{ status: number; stdout: string; stderr: string }>((done) =>
      execFile(
        process.execPath,
        ['src/cli.ts', ...args],
        { env: { ...process.env, NERV_HOME: home, NERV_PORT: '9' } },
        (error, stdout, stderr) =>
          done({ status: error ? ((error as { code?: number }).code ?? 1) : 0, stdout, stderr }),
      ),
    );

describe('B-368-T04 an outside agent registers itself', () => {
  it('across the join: agent start lists it running and read-only with its what and PR, end removes it', async () => {
    const home = mkdtempSync(join(tmpdir(), 'nerv-outside-agent-'));
    const cli = cliIn(home);
    const store = new Store(databasePath(home));
    const token = 'a'.repeat(32);
    const server = makeServer(store, token, { language: 'en', timeZone: 'Europe/Rome' });
    try {
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const get = (path: string) => fetch(origin + path, { headers: { authorization: 'Bearer ' + token } });
      const jobs = async () => ((await (await get('/api/coding/jobs')).json()) as { jobs: CodingJobSummary[] }).jobs;

      assert.deepEqual(await jobs(), []);
      assert.notEqual((await cli('agent', 'start', '--what', 'reviewing')).status, 0, 'a step is required');
      const started = await cli(
        'agent',
        'start',
        '--step',
        'beta:F-002-T01',
        '--what',
        'reviewing the plan',
        '--pr',
        '7',
      );
      assert.equal(started.status, 0, started.stderr);
      const [job, ...rest] = await jobs();
      assert.equal(rest.length, 0);
      assert.deepEqual(
        [job?.repoId, job?.stepId, job?.state, job?.external, job?.what, job?.pr],
        ['beta', 'F-002-T01', 'running', true, 'reviewing the plan', 7],
      );
      assert.deepEqual(
        runningAgents(await jobs()).map((a) => [a.project, a.step]),
        [['Beta', 'F-002-T01']],
      );
      // Read-only: NERV did not start it, so it has no output to follow.
      assert.equal((await get(`/api/coding/jobs/${job!.jobId}/output`)).status, 404);

      assert.equal((await cli('agent', 'end', '--step', 'beta:F-002-T01')).status, 0);
      assert.deepEqual(await jobs(), []);
    } finally {
      await new Promise((done) => {
        server.close(() => done(undefined));
        server.closeAllConnections();
      });
      store.close();
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('a claim with no heartbeat for 30 minutes ends on its own; a beat keeps it', async () => {
    const home = mkdtempSync(join(tmpdir(), 'nerv-outside-agent-'));
    const store = new Store(databasePath(home));
    try {
      const t0 = new Date('2026-12-20T10:00:00Z');
      const at = (min: number) => new Date(t0.getTime() + min * 60_000);
      const agents = store.outsideAgents();
      agents.start('beta:F-002-T01', 'one', null, t0);
      agents.start('beta:F-003-T01', 'two', null, t0);
      agents.beat('beta:F-003-T01', at(20));
      assert.deepEqual(
        agents.running(at(29)).map((a) => a.stepId),
        ['F-002-T01', 'F-003-T01'],
      );
      assert.deepEqual(
        agents.running(at(31)).map((a) => a.stepId),
        ['F-003-T01'],
      );
      assert.deepEqual(agents.running(at(51)), []);
    } finally {
      store.close();
      rmSync(home, { recursive: true, force: true });
    }
  });
});
