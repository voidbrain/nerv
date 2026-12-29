import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { buildAgentCommand } from '../src/coding-agents.ts';
import { runCodingJobInWorktree } from '../src/coding-job.ts';
import { JOB_TOOLS, jobTools, keepJobTools, toolsOfJob } from '../src/job-tools.ts';

// F-258-T05 (owner 2026-12-29: "per-job tool selection now"): every turn of a job reads its tools again.
const toolsOf = (worktree: string): string[] => {
  const { args } = buildAgentCommand('claude', { prompt: 'x', worktree });
  return args[args.indexOf('--tools') + 1]!.split(',');
};

describe('F-258-T05 the tools of a coding job', () => {
  it('an ordinary step gets the six tools a job works with, and nothing it is refused anyway', () => {
    const task = { capabilities: ['bounded-edit', 'typescript'], effort: { size: 'medium' }, acceptance: ['A test.'] };
    assert.deepEqual(jobTools(task), ['Read', 'Edit', 'Write', 'Glob', 'Grep', 'Bash']);
  });

  it('a wide step also gets the search helper, and one that reads the web gets the web', () => {
    assert.deepEqual(jobTools({ effort: { size: 'large' } }), [...JOB_TOOLS, 'Agent']);
    assert.deepEqual(jobTools({ capabilities: ['architecture-review'] }), [...JOB_TOOLS, 'Agent']);
    const web = [...JOB_TOOLS, 'WebSearch', 'WebFetch'];
    assert.deepEqual(jobTools({ acceptance: ['As https://example.com/docs says.'] }), web);
    assert.deepEqual(jobTools({ resources: ['https://example.com/api'] }), web);
    assert.deepEqual(jobTools({ capabilities: ['evidence-review'] }), [...JOB_TOOLS, 'Agent', 'WebSearch', 'WebFetch']);
  });

  it('a job whose step nobody can read keeps the helper and the web: NERV cannot tell what it needs', () => {
    const all = [...JOB_TOOLS, 'Agent', 'WebSearch', 'WebFetch'];
    for (const task of [undefined, null, 'x', []]) assert.deepEqual(jobTools(task), all);
    assert.deepEqual(toolsOf('/no-step'), all);
  });

  it("the claude program starts with its own job's tools, until the job has ended", () => {
    const done = keepJobTools('/w', { capabilities: ['bounded-edit'] });
    assert.deepEqual(toolsOf('/w'), [...JOB_TOOLS]);
    assert.ok(toolsOf('/other').includes('Agent'));
    done();
    assert.ok(toolsOf('/w').includes('Agent'));
  });

  it("a started job's tools come from its step as committed at its start, not from what the job writes", async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-job-tools-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const path = join(root, 'alpha');
    const step = 'docs/work/tasks/B-001-T01.json';
    mkdirSync(join(path, 'docs/work/tasks'), { recursive: true });
    writeFileSync(join(path, step), JSON.stringify({ id: 'B-001-T01', capabilities: ['bounded-edit'] }));
    const git = (...args: string[]) => execFileSync('git', ['-C', path, ...args]);
    execFileSync('git', ['init', '-q', '-b', 'main', path]);
    git('add', '.');
    git('-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'commit', '-qm', 'a');
    let worktree = '';
    let seen: string[] = [];
    await runCodingJobInWorktree(
      { repoId: 'alpha', jobId: 'j-tools', prompt: 'Do the step.', stepId: 'B-001-T01' },
      [{ id: 'alpha', localPath: path, defaultBranch: 'main' }],
      async (folder) => {
        worktree = folder;
        writeFileSync(join(folder, step), JSON.stringify({ id: 'B-001-T01', effort: { size: 'large' } }));
        seen = toolsOf(folder);
        return { testPassed: true, testSummary: 'ok', tokens: 0, costUsd: 0 };
      },
    );
    assert.deepEqual(seen, [...JOB_TOOLS]);
    assert.ok(toolsOfJob(worktree).includes('Agent'), 'nothing is kept after the job');
  });
});
