import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { buildAgentCommand } from '../src/coding-agents.ts';
import { CodingJobs } from '../src/coding-job-runner.ts';
import { Store } from '../src/store.ts';

// F-185-T20 (docs/design/F-185-T04.md, part b): a queue job's agent gets the queue's MCP server, so it reports
// queue_progress itself; nothing else is added and no permission is bypassed.
const server = { command: '/opt/node', args: ['/nerv/src/cli.ts', 'mcp-queue', '--queue', '2', '--home', '/h/.nerv'] };
const BYPASS = /bypass|dangerously|full-auto|yolo/i;

const dirs: string[] = [];
const stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) s.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('F-185-T20 the queue MCP server in the job configuration', () => {
  it('claude: only the queue server, its tools allowed, no bypass', () => {
    const { args } = buildAgentCommand('claude', { prompt: 'do X', worktree: '/w', queueMcp: server });
    const at = args.indexOf('--mcp-config');
    assert.ok(at > 0);
    assert.deepEqual(JSON.parse(args[at + 1]!), {
      mcpServers: { 'nerv-queue': { type: 'stdio', command: '/opt/node', args: server.args } },
    });
    assert.deepEqual(args.slice(at + 2, at + 5), ['--strict-mcp-config', '--allowedTools', 'mcp__nerv-queue__*']);
    assert.ok(!args.some((a) => BYPASS.test(a)), args.join(' '));
  });

  it('codex: the queue server as config overrides, sandbox unchanged, no bypass', () => {
    const { args } = buildAgentCommand('codex', { prompt: 'do X', worktree: '/w', queueMcp: server });
    assert.deepEqual(args, [
      'exec',
      '--json',
      '-C',
      '/w',
      '--sandbox',
      'workspace-write',
      '-c',
      'sandbox_workspace_write.network_access=false',
      '-c',
      'mcp_servers.nerv-queue.command="/opt/node"',
      '-c',
      `mcp_servers.nerv-queue.args=${JSON.stringify(server.args)}`,
      'do X',
    ]);
    assert.ok(!args.some((a) => BYPASS.test(a)), args.join(' '));
  });

  it('a job with no queue gets no MCP server', () => {
    const mcp = (kind: 'claude' | 'codex') =>
      buildAgentCommand(kind, { prompt: 'p', worktree: '/w' }).args.filter((a) => /mcp/i.test(a));
    // B-614: strict with none named: neither the owner's own nor one from a file in the worktree.
    assert.deepEqual([mcp('claude'), mcp('codex')], [['--strict-mcp-config'], []]);
  });

  it('CodingJobs hands a queue job its queue number, and an owner job none', async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-queue-door-'));
    dirs.push(root);
    const repo = join(root, 'sample');
    execFileSync('git', ['init', '-q', '-b', 'main', repo]);
    writeFileSync(join(repo, 'a.txt'), '1\n');
    execFileSync('git', ['-C', repo, 'add', '.']);
    execFileSync('git', ['-C', repo, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'commit', '-qm', 'a']);
    const store = new Store(join(root, 'nerv.db'));
    stores.push(store);
    const queues: (number | undefined)[] = [];
    const jobs = new CodingJobs({
      db: store.db,
      allowlist: () => [{ id: 'sample', localPath: repo, defaultBranch: 'main' }],
      runnerFor: (_agent, _model, { queue } = {}) => {
        queues.push(queue);
        return async () => ({ testPassed: true, testSummary: 'ok', tokens: 0, costUsd: 0 });
      },
      notify: () => {},
    });
    const sortie = store.ledger.openSortie('owner', 'x', 'trusted');
    const a = jobs.start({ repoId: 'sample', agent: 'claude', prompt: 'p', onBehalfOf: 'queue 2' }, sortie);
    await jobs.settled(a.jobId);
    const b = jobs.start({ repoId: 'sample', agent: 'claude', prompt: 'p' }, sortie);
    await jobs.settled(b.jobId);
    assert.deepEqual(queues, [2, undefined]);
  });
});
