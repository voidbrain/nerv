import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { CodingJobSteps, runCodingJobSteps } from '../../src/coding-job-steps.ts';
import type { CodingJobAgentRunner } from '../../src/coding-job.ts';

for (const k of Object.keys(process.env)) if (k.startsWith('GIT_')) delete process.env[k];
const root = mkdtempSync(join(tmpdir(), 'nerv-f128-t03-'));
const repo = join(root, 'scratch');
const git = (...a: string[]) =>
  execFileSync('git', ['-C', repo, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...a]).toString();
execFileSync('git', ['init', '-q', '-b', 'main', repo]);
writeFileSync(join(repo, 'AGENTS.md'), '# Scratch rules\nKeep changes small.\n');
git('add', '.');
git('commit', '-qm', 'init');
const allowlist = [{ id: 'scratch', localPath: repo, defaultBranch: 'main' }];
const dbPath = join(root, 'steps.db');

const prompts: string[] = [];
const runner: CodingJobAgentRunner = async (worktree, prompt) => {
  prompts.push(prompt);
  const n = prompts.length;
  writeFileSync(join(worktree, `step${n}.txt`), `written by session ${n}\n`);
  return { testPassed: true, testSummary: `session ${n} wrote step${n}.txt`, tokens: 10, costUsd: 0 };
};

try {
  // Check 1: a route below the threshold is refused with its reason, before any worktree or agent run.
  let db = new DatabaseSync(dbPath);
  let steps = new CodingJobSteps(db);
  steps.plan({ jobId: 'refused', repoId: 'scratch', agent: 'claude', model: null, stepId: null, prompt: 'Add notes.' }, [
    'Write step1.txt',
    'Write step2.txt',
  ]);
  try {
    await runCodingJobSteps(steps, 'refused', allowlist, runner, { route: { contextTokens: 16_000 } });
    console.log('CHECK 1 FAILED: route was not refused');
  } catch (e) {
    console.log('CHECK 1 refused:', (e as Error).message);
  }
  console.log('CHECK 1 agent sessions started:', prompts.length);

  // Check 2: a two-step job completes; step 2 starts from step 1's handoff, read back after a database reopen.
  steps.plan({ jobId: 'two', repoId: 'scratch', agent: 'claude', model: null, stepId: null, prompt: 'Add notes.' }, [
    'Write step1.txt',
    'Write step2.txt',
  ]);
  const res = await runCodingJobSteps(steps, 'two', allowlist, runner, { route: { contextTokens: 200_000 } });
  db.close();
  db = new DatabaseSync(dbPath);
  steps = new CodingJobSteps(db);
  console.log('CHECK 2 status:', res.status, 'sessions:', prompts.length);
  console.log('CHECK 2 persisted steps after reopen:', JSON.stringify(steps.steps('two')));
  console.log('CHECK 2 step 2 prompt carries handoff:', /Handoff from step 1:\nsession 1 wrote step1\.txt/.test(prompts[0]!) === false && /Handoff from step 1:\nsession 1 wrote step1\.txt/.test(prompts[1]!));
  console.log('CHECK 2 files in job worktree diff:', res.diffSummary.replaceAll('\n', ' | '));
  console.log('CHECK 2 primary checkout untouched:', JSON.stringify(git('status', '--porcelain')));
  db.close();
} finally {
  rmSync(root, { recursive: true, force: true });
}
