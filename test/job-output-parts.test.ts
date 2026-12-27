// B-577: a coding job's whole kept output reaches the dashboard through the real processes: one answer between them
// holds 64 KB, and the output kept is as long, longer still as JSON.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it } from 'node:test';
import { OUTPUT_BOUND, readOutputEvents } from '../src/coding-job-output.ts';
import { databasePath } from '../src/config.ts';
import { Runtime } from '../src/runtime.ts';
import { makeServer } from '../src/server.ts';

// codingRepos takes only POSIX absolute paths, so coding jobs run on macOS and Linux only.
it(
  'B-577: a job that printed all that is kept can be opened',
  { skip: process.platform === 'win32', timeout: 120_000 },
  async () => {
    const home = mkdtempSync(join(tmpdir(), 'nerv-job-output-parts-'));
    const repo = join(home, 'alpha');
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
    // Colour codes, accents and an emoji: each longer in the answer than in the text.
    let printed = '';
    for (let i = 0; printed.length < OUTPUT_BOUND * 1.5; i++)
      printed += `\u001b[32m✔\u001b[0m prova ${i} è già "finita" 🧱\n`;
    const log = join(home, 'agents.log');
    writeFileSync(`${log}.out`, printed);
    const token = 'j'.repeat(32);
    const served = async (): Promise<[Runtime, ReturnType<typeof makeServer>]> => {
      const runtime = new Runtime(databasePath(home), undefined, home, { codingAgentLog: log, freeGB: () => 100 });
      const api = makeServer(runtime, token, { language: 'en', timeZone: 'Europe/Rome' });
      await runtime.ready();
      await new Promise<void>((done) => api.listen(0, '127.0.0.1', () => done()));
      return [runtime, api];
    };
    let [runtime, api] = await served();
    const close = async () => {
      await new Promise<void>((done) => {
        api.close(() => done());
        api.closeAllConnections();
      });
      await runtime.close();
    };
    const opens = async (jobId: string) => {
      const res = await fetch(
        `http://127.0.0.1:${(api.address() as AddressInfo).port}/api/coding/jobs/${jobId}/output`,
        { headers: { authorization: 'Bearer ' + token }, signal: AbortSignal.timeout(60_000) },
      );
      assert.equal(res.status, 200, res.ok ? '' : await res.text());
      const { events } = readOutputEvents('', await res.text());
      const parts = events
        .filter((e) => e.event === 'output')
        .map((e) => e.data as { text: string; truncated: boolean });
      assert.equal(parts.map((p) => p.text).join(''), printed.slice(-OUTPUT_BOUND), 'all that is kept, in order');
      assert.deepEqual(
        parts.map((p) => p.truncated),
        parts.map((_, i) => i === 0),
        'only the first part says that older output is gone',
      );
      assert.equal(events.at(-1)?.event, 'end');
    };
    try {
      await runtime.act({
        request: 'x',
        tool: 'coding.start_job',
        args: { repoId: 'alpha', agent: 'claude', prompt: 'p' },
      });
      const card = (await runtime.approvals(5)).find((a) => a.card.tool === 'coding.start_job')!;
      await runtime.decide(card.id, 'approve', 'api');
      let job: { jobId: string; state: string } | undefined;
      for (const end = Date.now() + 60_000; job?.state !== 'completed' && Date.now() < end;) {
        await new Promise((r) => setTimeout(r, 100));
        job = (await runtime.codingJobList())[0];
      }
      assert.equal(job?.state, 'completed');
      await opens(job.jobId);
      // F-216-T06: and so after a restart, from what NERV kept.
      await close();
      [runtime, api] = await served();
      await opens(job.jobId);
    } finally {
      await close();
      rmSync(home, { recursive: true, force: true });
    }
  },
);
