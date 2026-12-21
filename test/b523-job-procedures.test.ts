// B-523-T01: a coding job sees one rule for push and PR (NERV's, over AGENTS.md's) and is told the exact procedure
// files its step triggers, from the step's task file in the job's worktree. Invented repository, step and text only.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, it } from 'node:test';
import { CodingJobs } from '../src/coding-job-runner.ts';
import { runCodingJobInWorktree } from '../src/coding-job.ts';
import { JOB_RULES, jobCommandVerdict } from '../src/job-commands.ts';
import { Store } from '../src/store.ts';

const roots: string[] = [];
const stores: Store[] = [];
after(() => {
  for (const s of stores.splice(0)) s.close();
  roots.forEach((r) => rmSync(r, { recursive: true, force: true }));
});

const AGENTS = [
  '| Before you | Read |',
  '|---|---|',
  '| start a session | [session start](docs/agents/session-start.md) |',
  '| change Angular code (`web/`) | [Angular rules](docs/agents/angular.md) <!-- project --> |',
  '| change tests or coverage | [coverage guide](docs/agents/coverage-guide.md) |',
  '| change AGENTS.md, CLAUDE.md, BACKLOG-RULES or `docs/backlog/` | [rule review](docs/agents/rule-review.md) |',
  '',
].join('\n');

/** A repository with the procedure files, AGENTS.md's table and one step per resource list. */
function repo(steps: Record<string, string[]>) {
  const root = mkdtempSync(join(tmpdir(), 'nerv-b523-'));
  roots.push(root);
  const path = join(root, 'alpha');
  const files: Record<string, string> = { 'AGENTS.md': AGENTS, 'a.txt': '1\n' };
  for (const f of [
    'docs/agents/session-start.md',
    'docs/agents/angular.md',
    'docs/agents/coverage-guide.md',
    'docs/agents/rule-review.md',
    'docs/STYLE-GUIDE.md',
    'docs/BACKLOG-RULES.md',
  ])
    files[f] = '# procedure\n';
  for (const [id, resources] of Object.entries(steps))
    files[`docs/work/tasks/${id}.json`] = JSON.stringify({ id, resources });
  execFileSync('git', ['init', '-q', '-b', 'main', path]);
  for (const [f, text] of Object.entries(files)) {
    mkdirSync(dirname(join(path, f)), { recursive: true });
    writeFileSync(join(path, f), text);
  }
  execFileSync('git', ['-C', path, 'add', '.']);
  execFileSync('git', ['-C', path, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'commit', '-qm', 'a']);
  return { root, path };
}

async function promptFor(steps: Record<string, string[]>, stepId: string | undefined): Promise<string> {
  const { path } = repo(steps);
  let seen = '';
  await runCodingJobInWorktree(
    { repoId: 'alpha', jobId: `j-${Math.random().toString(36).slice(2, 8)}`, prompt: 'Do the step.', stepId },
    [{ id: 'alpha', localPath: path, defaultBranch: 'main' }],
    async (_worktree, prompt) => {
      seen = prompt;
      return { testPassed: true, testSummary: 'ok', tokens: 0, costUsd: 0 };
    },
  );
  return seen;
}

describe('B-523-T01 job rules and the procedures a step triggers', () => {
  it('JOB_RULES replaces AGENTS.md on push, PR and landing, and says AGENTS.md is already loaded', () => {
    assert.match(
      JOB_RULES,
      /These rules replace what AGENTS\.md and the prompt say about pushing, opening or updating a pull request and landing it: NERV does those/,
    );
    assert.match(JOB_RULES, /AGENTS\.md is already in your context \(CLAUDE\.md loads it\): do not open it again/);
    assert.match(JOB_RULES, /read the procedure files the prompt names for your step/);
    assert.match(JOB_RULES, /NERV pushes the branch and opens the PR after the owner approves/);
  });

  it('JOB_RULES tells a job to map a long source and read line ranges, which its commands allow', () => {
    assert.match(
      JOB_RULES,
      /For a source file over 400 lines run npm run code:map -- <path> and Read only the line ranges you need \(offset and limit\); Grep with files-only output first, then narrow\./,
    );
    const { path } = repo({});
    assert.deepEqual(jobCommandVerdict('npm run code:map -- src/x.ts', path), { ok: true });
  });

  it('JOB_RULES tells a job to format before its first check:fast', () => {
    assert.match(JOB_RULES, /Run npm run format before your first npm run check:fast\./);
  });

  it('names the exact files: Angular rules and style guide for web/, backlog rules for a record, nothing else', async () => {
    const prompt = await promptFor({ 'B-001-T01': ['web/src/app/x.ts', 'docs/work/records/B-001.md'] }, 'B-001-T01');
    assert.equal(
      prompt,
      'Do the step.\n\nProcedures this step triggers (from its task file\'s resources; AGENTS.md, "Procedures: read before the task"): read docs/BACKLOG-RULES.md, docs/agents/angular.md, docs/STYLE-GUIDE.md before you change files.',
    );
  });

  it('follows the folders AGENTS.md names, and test/ for the coverage guide', async () => {
    const prompt = await promptFor(
      { 'B-002-T01': ['src/x.ts', 'test/x.test.ts', 'docs/backlog/records.md'] },
      'B-002-T01',
    );
    assert.match(
      prompt,
      /read docs\/agents\/rule-review\.md, docs\/agents\/coverage-guide\.md before you change files\.$/,
    );
  });

  it('adds nothing without a step, a task file or a triggered procedure', async () => {
    assert.equal(await promptFor({}, undefined), 'Do the step.');
    assert.equal(await promptFor({}, 'B-003-T01'), 'Do the step.');
    assert.equal(await promptFor({ 'B-004-T01': ['src/x.ts'] }, 'B-004-T01'), 'Do the step.');
  });

  it('a job started for a step reaches its agent with the step procedures (CodingJobs to the worktree run)', async () => {
    const { root, path } = repo({ 'B-005-T01': ['docs/work/records/B-005.md'] });
    const store = new Store(join(root, 'nerv.db'));
    stores.push(store);
    const seen: string[] = [];
    store.codingJobs = new CodingJobs({
      db: store.db,
      allowlist: () => [{ id: 'alpha', localPath: path, defaultBranch: 'main' }],
      runnerFor: () => async (_worktree, prompt) => {
        seen.push(prompt);
        return { testPassed: true, testSummary: 'ok', tokens: 0, costUsd: 0 };
      },
      notify: () => {},
    });
    const sortie = store.ledger.openSortie('owner', 'Start a coding job', 'trusted');
    store.codingJobs.start({ repoId: 'alpha', agent: 'claude', prompt: 'Do the step.', stepId: 'B-005-T01' }, sortie);
    for (const end = Date.now() + 10_000; !seen.length && Date.now() < end;)
      await new Promise((r) => setTimeout(r, 20));
    assert.match(seen[0] ?? '', /: read docs\/BACKLOG-RULES\.md before you change files\.$/);
  });
});
