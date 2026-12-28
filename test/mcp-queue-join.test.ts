// F-185-T08 across the join: `nerv queue` freezes a batch, NERV's own stdio McpClient starts `nerv mcp-queue`, reads
// the batch and writes progress, and `nerv queue --json` shows it. A temporary home as --home and as HOME, so nothing
// opens the owner's database. Invented data only.
// B-369-T10: each start of the CLI took 12 s or more on a slow Windows runner, where five passed the 60 s limit of a test:
// one freeze, one MCP server and one last read say it all, and the open session shows its own state in between.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it } from 'node:test';
import { PROMOTION_MARKER_FILE } from '../src/coordinator-promote.ts';
import { McpClient } from '../src/mcp.ts';

const steps = ['alpha:F-001-T01', 'beta:F-002-T01'];

it('F-185-T08: an MCP client reads its batch and writes progress, and the CLI shows it', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nerv-mcp-queue-'));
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
  // McpClient passes the child PATH, HOME and LANG only: HOME is the temporary one.
  process.env.HOME = root;
  const client = new McpClient({
    id: 'nerv-queue',
    command: process.execPath,
    args: ['src/cli.ts', 'mcp-queue', '--queue', '1', '--home', home],
  });
  try {
    const frozen = await cli('queue', '1', 'freeze', ...steps);
    assert.equal(frozen.status, 0, frozen.stderr);
    assert.deepEqual(
      (await client.listTools()).map((t) => t.name),
      // F-185-T15 (deliberate): queue_report joins the two tools.
      ['queue_batch', 'queue_progress', 'queue_report'],
    );
    const batch = await client.callTool('queue_batch', {});
    assert.match(batch.text, /Q-01, batch 1: 2 steps/);
    const done = await client.callTool('queue_progress', { step: steps[0], state: 'done', pr: 12, note: 'in a train' });
    assert.equal(done.isError, false, done.text);
    const refused = await client.callTool('queue_progress', { step: steps[1], state: 'skipped' });
    assert.equal(refused.isError, true);
    assert.match(refused.text, /a skipped step says why/);
    // A promotion that starts mid-session refuses the next call: nothing is written.
    writeFileSync(join(home, PROMOTION_MARKER_FILE), '{}');
    const late = await client.callTool('queue_progress', { step: steps[1], state: 'done' });
    assert.equal(late.isError, true);
    assert.match(late.text, /promotion is in progress/);
    rmSync(join(home, PROMOTION_MARKER_FILE));
    const after = await client.callTool('queue_batch', {});
    assert.match(after.text, /^2\. \[ \] beta:F-002-T01$/m);
    assert.equal(existsSync(join(root, '.nerv', 'nerv.sqlite')), true);
    // F-185-T15: the closing sweep and the report through the same door, and the CLI shows them.
    const skip = await client.callTool('queue_progress', {
      step: steps[1],
      state: 'skipped',
      note: 'waits on a design',
    });
    assert.equal(skip.isError, false, skip.text);
    const swept = await client.callTool('queue_progress', { step: 'sweep', state: 'done', note: '#20' });
    assert.equal(swept.isError, false, swept.text);
    const report = 'Landed: #12\nFailed: none\nWaiting on the owner: none\nNext batch: the rest';
    const reported = await client.callTool('queue_report', { text: report });
    assert.equal(reported.isError, false, reported.text);
    const closed = JSON.parse((await cli('queue', '1', '--json')).stdout) as {
      steps: { step: string; state: string; pr: number | null; note: string | null }[];
      closing: { sweep: string; note: string | null; report: string | null };
    };
    assert.deepEqual(closed.steps[0], { ...closed.steps[0], state: 'done', pr: 12, note: 'in a train' });
    assert.equal(closed.steps[1]!.state, 'skipped');
    assert.deepEqual([closed.closing.sweep, closed.closing.note, closed.closing.report], ['done', '#20', report]);
  } finally {
    client.close();
    process.env.HOME = realHome;
    rmSync(root, { recursive: true, force: true });
  }
});
