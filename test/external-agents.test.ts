// B-368-T03 (owner 2026-12-13, "i think i still dont see situation real time"): the coding jobs list (job view and
// header strip) shows each agent that said it runs with `nerv queue N start`, read-only, until `nerv queue N end`.
// A test across the command, the store and the job view's list. Invented data only.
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

const steps = ['alpha:F-001-T01', 'beta:F-002-T01'];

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

describe('B-368-T03 an agent outside NERV in the coding jobs list', () => {
  it('across the join: queue start lists it running and read-only, queue end removes it; no output, no stop', async () => {
    const home = mkdtempSync(join(tmpdir(), 'nerv-external-agent-'));
    const cli = cliIn(home);
    const store = new Store(databasePath(home));
    const token = 'a'.repeat(32);
    const server = makeServer(store, token, { language: 'en', timeZone: 'Europe/Rome' });
    try {
      assert.equal((await cli('queue', '2', 'freeze', ...steps)).status, 0);
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const get = (path: string) => fetch(origin + path, { headers: { authorization: 'Bearer ' + token } });
      const jobs = async () => ((await (await get('/api/coding/jobs')).json()) as { jobs: CodingJobSummary[] }).jobs;

      assert.deepEqual(await jobs(), []);
      assert.equal((await cli('queue', '2', 'start', steps[1]!, '--runner', 'claude')).status, 0);
      const [job, ...rest] = await jobs();
      assert.equal(rest.length, 0);
      assert.deepEqual(
        [job?.jobId, job?.repoId, job?.stepId, job?.agent, job?.state, job?.external],
        ['queue-2', 'beta', 'F-002-T01', 'claude', 'running', true],
      );
      // The header strip counts it, with its project and step.
      assert.deepEqual(
        runningAgents(await jobs()).map((a) => [a.project, a.step, a.agent]),
        [['Beta', 'F-002-T01', 'claude']],
      );
      // Read-only: NERV did not start it, so it has no output to follow.
      assert.equal((await get('/api/coding/jobs/queue-2/output')).status, 404);

      assert.equal((await cli('queue', '2', 'end')).status, 0);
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
});
