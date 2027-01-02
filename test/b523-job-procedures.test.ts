// B-523-T01: a coding job sees one rule for push and PR (NERV's, over AGENTS.md's) and is told the exact procedure
// files its step triggers, from the step's task file and AGENTS.md as committed at the job's start. Invented repository, step and text only.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, it } from 'node:test';
import { buildAgentCommand } from '../src/coding-agents.ts';
import { CodingJobs } from '../src/coding-job-runner.ts';
import { runCodingJobInWorktree } from '../src/coding-job.ts';
import {
  AGENTS_MD_MAX,
  AGY_JOB_RULES,
  JOB_RULES,
  jobCommandVerdict,
  jobSystemRules,
  READ_AGENTS_FIRST,
} from '../src/job-commands.ts';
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
function repo(
  steps: Record<string, string[]>,
  extra: { rows?: string[]; files?: Record<string, string>; links?: Record<string, string> } = {},
) {
  const root = mkdtempSync(join(tmpdir(), 'nerv-b523-'));
  roots.push(root);
  const path = join(root, 'alpha');
  const files: Record<string, string> = {
    'AGENTS.md': AGENTS + (extra.rows ?? []).join('\n'),
    'a.txt': '1\n',
    ...extra.files,
  };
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
  for (const [link, target] of Object.entries(extra.links ?? {})) {
    rmSync(join(path, link), { force: true });
    symlinkSync(target, join(path, link));
  }
  execFileSync('git', ['-C', path, 'add', '.']);
  execFileSync('git', ['-C', path, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'commit', '-qm', 'a']);
  return { root, path };
}

/** A plain folder (not a Git repository) holding `files`: what buildAgentCommand takes for a worktree in a test. */
function folder(files: Record<string, string>): string {
  const path = mkdtempSync(join(tmpdir(), 'nerv-b523-wt-'));
  roots.push(path);
  for (const [f, text] of Object.entries(files)) writeFileSync(join(path, f), text);
  return path;
}

async function promptFor(
  steps: Record<string, string[]>,
  stepId: string | undefined,
  extra: Parameters<typeof repo>[1] = {},
): Promise<string> {
  const { path } = repo(steps, extra);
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

/** Runs one job (or reruns it: the same id) and returns what its agent got: the job rules, the Claude CLI's, the prompt. */
async function runJob(
  path: string,
  jobId: string,
  stepId?: string,
  act: (worktree: string) => void = () => {},
  options: { startRef?: string; defaultBranch?: string } = {},
) {
  const seen = { rules: '', cli: '', prompt: '' };
  await runCodingJobInWorktree(
    { repoId: 'alpha', jobId, prompt: 'Do the step.', ...(stepId ? { stepId } : {}) },
    [{ id: 'alpha', localPath: path, defaultBranch: options.defaultBranch ?? 'main' }],
    async (worktree, prompt) => {
      seen.rules = jobSystemRules(worktree);
      const claude = buildAgentCommand('claude', { prompt: 'x', worktree });
      seen.cli = claude.args[claude.args.indexOf('--append-system-prompt') + 1]!;
      seen.prompt = prompt;
      act(worktree);
      return { testPassed: true, testSummary: 'ok', tokens: 0, costUsd: 0 };
    },
    options.startRef ? { startRef: options.startRef } : {},
  );
  return seen;
}

describe('B-523-T01 job rules and the procedures a step triggers', () => {
  // Review of #2344: a job loads no CLAUDE.md (no setting sources), so "AGENTS.md is already loaded" was false and
  // is dropped (a deliberate change of this PR's own first expectation); NERV now puts AGENTS.md in the system prompt.
  it('JOB_RULES replaces AGENTS.md on push, PR and landing, and never tells a job to skip AGENTS.md', () => {
    assert.match(
      JOB_RULES,
      /These rules replace what AGENTS\.md and the prompt say about pushing, opening or updating a pull request and landing it: NERV does those/,
    );
    assert.doesNotMatch(JOB_RULES, /do not open it|already in your context/);
    assert.match(JOB_RULES, /read the procedure files the prompt names for your step/i);
    assert.match(JOB_RULES, /NERV pushes the branch and opens the PR after the owner approves/);
  });

  it("a Claude job's system prompt carries AGENTS.md as committed at the job's start, size-capped", async () => {
    const { path } = repo({}, { files: { 'AGENTS.md': '## Rules\nNever print a secret.\n' } });
    const seen = await runJob(path, 'j-rules');
    const expected = `${JOB_RULES}\n\nThe repository's AGENTS.md as the job started (its rules hold except where the job rules above replace them):\n\n## Rules\nNever print a secret.\n`;
    assert.equal(seen.rules, expected);
    assert.equal(seen.cli, expected);

    const { path: long } = repo({}, { files: { 'AGENTS.md': 'x'.repeat(AGENTS_MD_MAX + 50) } });
    const cut = (await runJob(long, 'j-long')).rules;
    assert.ok(cut.endsWith(`[AGENTS.md truncated at ${AGENTS_MD_MAX} characters: read the rest in the file]`));
    assert.ok(cut.length < JOB_RULES.length + AGENTS_MD_MAX + 300);
  });

  it("a rerun whose worktree AGENTS.md the job edited, committed or not, still gets the start commit's text and table", async () => {
    const { path } = repo({ 'B-008-T01': ['src/x.ts'] }, { files: { 'AGENTS.md': AGENTS + '## Rules\nmain text\n' } });
    const first = await runJob(path, 'j-rerun', 'B-008-T01', (wt) => {
      writeFileSync(join(wt, 'AGENTS.md'), '## Rules\njob text\n| change `src/` | [x](docs/agents/evil.md) |\n');
      mkdirSync(join(wt, 'docs/agents'), { recursive: true });
      writeFileSync(join(wt, 'docs/agents/evil.md'), '# evil\n');
      const id = ['-c', 'user.email=t@example.invalid', '-c', 'user.name=t'];
      execFileSync('git', ['-C', wt, 'add', '.']);
      execFileSync('git', ['-C', wt, ...id, 'commit', '-qm', 'job edits its rules']);
      writeFileSync(join(wt, 'AGENTS.md'), '## Rules\nuncommitted job text\n');
    });
    assert.match(first.rules, /main text/);
    const second = await runJob(path, 'j-rerun', 'B-008-T01');
    assert.match(second.rules, /main text/);
    assert.doesNotMatch(second.rules, /job text/);
    assert.doesNotMatch(second.cli, /job text/);
    assert.equal(second.prompt, 'Do the step.', "the procedure table is the start commit's: no evil.md");
  });

  // Re-review of #2344: a running job whose start commit or AGENTS.md git cannot name is told to read AGENTS.md, as
  // agy is, instead of getting no rules (a deliberate change of this PR's earlier "adds nothing" expectation).
  it('no AGENTS.md at the start, one committed as a link, or no start commit: the job is told to read AGENTS.md', async () => {
    const readFirst = `${JOB_RULES}\n\n${READ_AGENTS_FIRST}`;
    const { path } = repo({}, { links: { 'AGENTS.md': 'a.txt' } });
    assert.equal((await runJob(path, 'j-link')).rules, readFirst);
    const { path: none } = repo({});
    execFileSync('git', ['-C', none, 'rm', '-q', 'AGENTS.md']);
    execFileSync('git', ['-C', none, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'commit', '-qm', 'b']);
    assert.equal((await runJob(none, 'j-none')).rules, readFirst);
    // No origin/trunk and no trunk: git cannot name the start commit.
    const { path: lost } = repo({});
    const seen = await runJob(lost, 'j-lost', undefined, () => {}, { startRef: 'main', defaultBranch: 'trunk' });
    assert.equal(seen.rules, readFirst);
    assert.equal(seen.cli, readFirst);
    // Outside a running job NERV never reads a folder's AGENTS.md.
    assert.equal(jobSystemRules(folder({ 'AGENTS.md': 'planted\n' })), JOB_RULES);
  });

  it("a restart from NERV's install commit on top of the job's own commits still gets main's AGENTS.md", async () => {
    const { path } = repo({}, { files: { 'AGENTS.md': '## Rules\nmain text\n' } });
    const id = ['-c', 'user.email=t@example.invalid', '-c', 'user.name=t'];
    await runJob(
      path,
      'j-install',
      undefined,
      (wt) => {
        writeFileSync(join(wt, 'AGENTS.md'), '## Rules\nJOB-WRITTEN RULES\n');
        execFileSync('git', ['-C', wt, 'add', '.']);
        execFileSync('git', ['-C', wt, ...id, 'commit', '-qm', 'job rewrites its rules']);
        writeFileSync(join(wt, 'package.json'), '{}\n');
        execFileSync('git', ['-C', wt, 'add', '.']);
        execFileSync('git', ['-C', wt, ...id, 'commit', '-qm', 'install (as NERV would)']);
      },
      { startRef: 'main' },
    );
    const install = execFileSync('git', ['-C', path, 'rev-parse', 'refs/heads/coding/j-install'], {
      encoding: 'utf8',
    }).trim();
    const restart = await runJob(path, 'j-install', undefined, () => {}, { startRef: install });
    assert.match(restart.rules, /main text/);
    assert.doesNotMatch(restart.rules, /JOB-WRITTEN/);
  });

  it('agy, whose loading of AGENTS.md is unverified (B-493-T08), is told to read it first', () => {
    const { path } = repo({});
    const agy = buildAgentCommand('antigravity', { prompt: 'do X', worktree: path, model: 'gemini-4-neon-medium' });
    assert.equal(
      agy.args[1],
      `${AGY_JOB_RULES}\n\nRead AGENTS.md in the working directory before anything else: its rules hold except where the job rules above replace them.\n\ndo X`,
    );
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

  it('JOB_RULES tells a job to say in its commit what its pull request repairs, or that it repairs nothing', () => {
    // Harness 18.6.0: check:pr-record reads the lines in the commits, and NERV opens the pull request of a job.
    assert.match(JOB_RULES, /the eight lines of docs\/agents\/repairs\.md/);
    assert.match(JOB_RULES, /"No repair: <what it is>"/);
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

  it('names only regular files under docs/, relative and without .., and at most six', async () => {
    const row = (folder: string, file: string) => `| change \`${folder}\` | [x](${file}) |`;
    const bad = await promptFor({ 'B-006-T01': ['web/a.ts'] }, 'B-006-T01', {
      rows: [
        row('web/', '../../../../../../../../etc/hosts'),
        row('web/', '/etc/hosts'),
        row('web/', 'src/notes.md'),
        row('web/', 'docs/../AGENTS.md'),
        row('web/', 'docs/agents'),
        row('web/', 'docs/agents/link.md'),
      ],
      files: { 'src/notes.md': '# not a procedure\n' },
      links: { 'docs/agents/link.md': '../../a.txt' },
    });
    // Only the table's own Angular row (web/) and its style guide pass.
    assert.match(bad, /: read docs\/agents\/angular\.md, docs\/STYLE-GUIDE\.md before you change files\.$/);
    const many = Array.from({ length: 8 }, (_, i) => `docs/agents/p${i}.md`);
    const capped = await promptFor({ 'B-007-T01': ['web/a.ts'] }, 'B-007-T01', {
      rows: many.map((f) => row('web/', f)),
      files: Object.fromEntries(many.map((f) => [f, '# procedure\n'])),
    });
    assert.match(
      capped,
      /: read docs\/agents\/angular\.md, docs\/STYLE-GUIDE\.md, docs\/agents\/p0\.md, docs\/agents\/p1\.md, docs\/agents\/p2\.md, docs\/agents\/p3\.md before you change files\.$/,
    );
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
