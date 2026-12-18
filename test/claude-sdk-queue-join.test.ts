// B-437-T01 across the join: the claude-sdk runner hands a fake SDK the nerv-queue server it was given; the fake SDK,
// as the real CLI would, starts that server (the real `nerv mcp-queue`) and calls queue_progress; the step's state
// changes in the queue store, and a call for another step is refused. A temporary home; invented data only.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { ApiCreditSpend, createClaudeSdkRunner, type SdkQuery } from '../src/claude-sdk-runner.ts';
import { McpClient } from '../src/mcp.ts';

const steps = ['alpha:F-001-T01', 'beta:F-002-T01'];

it('B-437-T01: a claude-sdk job reports its step through the real queue server into the store, and only its step', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nerv-sdk-queue-'));
  const home = join(root, '.nerv');
  const realHome = process.env.HOME;
  const cli = (...a: string[]) =>
    new Promise<{ status: number; stdout: string; stderr: string }>((done) =>
      execFile(
        process.execPath,
        ['src/cli.ts', ...a],
        { env: { ...process.env, HOME: root, NERV_HOME: home, NERV_PORT: '9' }, encoding: 'utf8' },
        (err, stdout, stderr) => done({ status: err ? Number(err.code ?? 1) : 0, stdout, stderr }),
      ),
    );
  process.env.HOME = root;
  const seen: { done: boolean; other: boolean; otherText: string }[] = [];
  // The fake SDK does what the CLI does with options.mcpServers: starts each server and lets the model call its tool.
  const query: SdkQuery = (call) =>
    (async function* () {
      const spec = (call.options?.mcpServers as Record<string, { command: string; args: string[] }>)['nerv-queue']!;
      const client = new McpClient({ id: 'nerv-queue', command: spec.command, args: spec.args });
      try {
        const own = await client.callTool('queue_progress', { step: steps[0], state: 'done', pr: 31 });
        const other = await client.callTool('queue_progress', { step: steps[1], state: 'done', pr: 32 });
        seen.push({ done: !own.isError, other: other.isError === true, otherText: other.text });
      } finally {
        client.close();
      }
      yield {
        type: 'result',
        subtype: 'success',
        is_error: false,
        result: 'ok',
        total_cost_usd: 0,
        session_id: 's',
      } as never;
    })();
  try {
    assert.equal((await cli('queue', '1', 'freeze', ...steps)).status, 0);
    const credit = {
      key: () => 'sk-ant-api03-FAKEFAKEFAKEFAKEFAKEFAKEFAKE0000',
      grant: async () => ({
        baseUrl: 'http://127.0.0.1:9',
        token: 'nerv-job-TESTTOKENTESTTOKENTESTTOKEN',
        usage: () => ({ tokens: 0, costUsd: 0 }),
        idle: async () => {},
        revoke: () => {},
      }),
    };
    const run = createClaudeSdkRunner({
      credit,
      caps: { jobUsd: 1, dayUsd: 5 },
      spend: new ApiCreditSpend(new DatabaseSync(':memory:')),
      today: () => '2026-12-13',
      timeoutMs: 20_000,
      env: { PATH: process.env.PATH },
      query,
      queueMcp: {
        command: process.execPath,
        args: ['src/cli.ts', 'mcp-queue', '--queue', '1', '--step', steps[0]!, '--home', home],
      },
    });
    await run(root, 'Work on step', new AbortController().signal);
    assert.equal(seen.length, 1);
    assert.equal(seen[0]!.done, true);
    assert.equal(seen[0]!.other, true, seen[0]!.otherText);
    const shown = JSON.parse((await cli('queue', '1', '--json')).stdout) as {
      steps: { step: string; state: string; pr: number | null }[];
    };
    assert.deepEqual(
      shown.steps.map((s) => [s.step, s.state, s.pr]),
      [
        [steps[0], 'done', 31],
        [steps[1], 'open', null],
      ],
    );
  } finally {
    process.env.HOME = realHome;
    rmSync(root, { recursive: true, force: true });
  }
});
