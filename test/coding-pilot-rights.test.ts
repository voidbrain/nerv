import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { describe, it } from 'node:test';
import { detachJobHead } from '../src/coding-job.ts';
import {
  codingPilots,
  offeredPilots,
  pilotCallVerdict,
  pilotMayUseWeb,
  pilotTools,
  type CodingPilot,
} from '../src/coding-pilots.ts';
import { buildAgentCommand } from '../src/coding-agents.ts';
import { jobCliSettings } from '../src/job-commands.ts';
import { jobTools } from '../src/job-tools.ts';
import { Store } from '../src/store.ts';

const WT = '/work/job-x';
const pilot = (id: string, own?: Record<string, unknown>): CodingPilot => {
  const found = codingPilots(own).pilots.find((p) => p.id === id);
  assert.ok(found, id);
  return found;
};
const only = (rights: string[], runner = 'claude') =>
  pilot('x', { x: { name: 'X', runner, model: 'default', rights, takes: ['ordinary'] } });
const ok = (p: CodingPilot, tool: string, input: Record<string, unknown> = {}) =>
  pilotCallVerdict(p, tool, input, WT)?.ok !== false;

describe('F-193-T19 the rights of a pilot are enforced before each call', () => {
  it('refuses a pilot without read every Read', () => {
    const p = only(['change']);
    assert.equal(ok(p, 'Read', { file_path: `${WT}/a.ts` }), false);
    assert.equal(ok(only(['read']), 'Read', { file_path: `${WT}/a.ts` }), true);
  });

  it('refuses a pilot without search Glob and Grep', () => {
    const p = only(['read']);
    assert.equal(ok(p, 'Grep', { pattern: 'a', path: WT }), false);
    assert.equal(ok(p, 'Glob', { pattern: '*.ts', path: WT }), false);
    assert.equal(ok(only(['search']), 'Grep', { pattern: 'a', path: WT }), true);
  });

  it('refuses a pilot without change Edit and Write', () => {
    const p = only(['read', 'search', 'commands', 'tests']);
    assert.equal(ok(p, 'Edit', { file_path: `${WT}/a.ts` }), false);
    assert.equal(ok(p, 'Write', { file_path: `${WT}/a.ts` }), false);
    assert.equal(ok(only(['change']), 'Write', { file_path: `${WT}/a.ts` }), true);
  });

  it('refuses a pilot without commands or tests every Bash call, and one with only tests any other command', () => {
    assert.equal(ok(only(['read', 'change']), 'Bash', { command: 'npm test' }), false);
    // What it may run of the tests, in a real worktree: test/pilot-tests-only.test.ts.
    const testing = only(['tests']);
    assert.equal(ok(testing, 'Bash', { command: 'npm ci --offline --ignore-scripts' }), true);
    assert.equal(ok(testing, 'Bash', { command: 'npm run lint' }), false);
    assert.equal(ok(only(['commands']), 'Bash', { command: 'npm run lint' }), true);
  });

  it('says which pilot has the right to the web, and gives no job more of it than a job has: none', () => {
    const p = only(['read', 'search']);
    assert.equal(pilotMayUseWeb(p), false);
    assert.equal(ok(p, 'WebSearch', { query: 'a' }), false);
    assert.equal(ok(p, 'WebFetch', { url: 'https://example.com' }), false);
    assert.equal(pilotMayUseWeb(pilot('scout')), true);
    assert.equal(ok(pilot('scout'), 'WebSearch', { query: 'a' }), false);
    assert.match(JSON.stringify(pilotCallVerdict(pilot('scout'), 'WebFetch', {}, WT)), /no job/);
  });

  it('refuses a pilot without helper the search helper', () => {
    const call = { subagent_type: 'Explore' };
    assert.equal(ok(only(['read']), 'Agent', call), false);
    assert.equal(ok(only(['helper']), 'Agent', call), true);
  });

  it('never gives more than a job may do, whatever the rights ask', () => {
    const all = only(['read', 'search', 'web', 'change', 'commands', 'tests', 'helper']);
    assert.equal(ok(all, 'Read', { file_path: '/etc/passwd' }), false);
    assert.equal(ok(all, 'Bash', { command: 'curl https://example.com' }), false);
    assert.equal(ok(all, 'Agent', { subagent_type: 'general-purpose' }), false);
    assert.equal(ok(all, 'Skill', {}), false);
  });

  it('starts a program with only the tools of the rights', () => {
    const job = jobTools(undefined);
    assert.deepEqual(pilotTools(pilot('reviewer'), job), ['Read', 'Glob', 'Grep', 'Bash']);
    assert.ok(!pilotTools(pilot('reviewer'), job).includes('Edit'));
    assert.deepEqual(pilotTools(pilot('scout'), job), ['Read', 'Glob', 'Grep'], 'no tool that the job does not have');
    assert.deepEqual(pilotTools({ name: 'X', rights: [] }, job), []);
  });

  it("starts the program with the pilot's tools and its rights in the hook", () => {
    const { args } = buildAgentCommand('claude', { prompt: 'x', worktree: WT, pilot: pilot('reviewer') });
    assert.equal(args[args.indexOf('--tools') + 1], 'Read,Glob,Grep,Bash');
    const settings = args[args.indexOf('--settings') + 1];
    assert.match(settings, /"rights\\":\[\\"read\\",\\"search\\",\\"tests\\"\]/);
    assert.deepEqual(
      JSON.parse(settings!).hooks.PreToolUse.map((h: { matcher: string }) => h.matcher),
      ['*'],
      'each call is checked, whatever the tool',
    );
    const plain = buildAgentCommand('claude', { prompt: 'x', worktree: WT }).args;
    assert.doesNotMatch(plain[plain.indexOf('--settings') + 1], /rights/);
  });

  it('does not offer a program without a tool list for a pilot it cannot keep the rights of', () => {
    const { pilots, refused } = offeredPilots(
      codingPilots({
        reader: { name: 'Reader', runner: 'codex', model: 'default', rights: ['read', 'search'], takes: ['explain'] },
        credit: { name: 'Credit', runner: 'claude-sdk', model: 'default', rights: ['read'], takes: ['explain'] },
        bad: { runner: 'gemini' },
      }),
    );
    const ids = pilots.map((p) => p.id);
    assert.deepEqual(refused.map((p) => p.id).sort(), ['bad', 'credit', 'reader']);
    assert.match(refused.find((p) => p.id === 'reader')!.reason, /codex/);
    assert.ok(!ids.includes('reader'));
    assert.ok(ids.includes('fixer'));
    assert.ok(ids.includes('reviewer'));
  });

  it('refuses a name that is no tool or right as it is written, and rights that are no list', () => {
    const all = only(['read', 'search', 'web', 'change', 'commands', 'tests', 'helper']);
    for (const tool of ['bash', 'READ', 'NotebookEdit', 'constructor', 'toString', '__proto__', 'mcp__other__run', ''])
      assert.equal(ok(all, tool, { file_path: `${WT}/a.ts`, command: 'npm test' }), false, tool);
    assert.equal(pilotCallVerdict({ name: 'X', rights: ['Read'] }, 'Read', { file_path: `${WT}/a` }, WT)?.ok, false);
    assert.equal(pilotCallVerdict({ name: 'X', rights: [] }, 'Read', { file_path: `${WT}/a` }, WT)?.ok, false);
    const words = { name: 'X', rights: 'read search' } as never;
    assert.equal(pilotCallVerdict(words, 'Read', { file_path: `${WT}/a` }, WT)?.ok, false);
  });

  it('leaves what it does not refuse of a change, and of the queue’s own tools, to the program’s rules, as in any job', () => {
    assert.equal(pilotCallVerdict(only(['change']), 'Edit', { file_path: `${WT}/.git` }, WT), null);
    assert.equal(pilotCallVerdict(only(['read']), 'mcp__nerv-queue__queue_progress', {}, WT), null);
  });

  it('a right is not had through another one: no change by git, no text by git or Grep', () => {
    const runs = only(['commands']);
    for (const command of ['git add a.ts', 'git commit -m x', 'git rm a.ts', 'git mv a.ts b.ts', 'git restore a.ts'])
      assert.equal(ok(runs, 'Bash', { command }), false, command);
    for (const command of ['git show HEAD:a.ts', 'git "show" HEAD', 'git diff', 'git log -p'])
      assert.equal(ok(runs, 'Bash', { command }), false, command);
    assert.equal(ok(runs, 'Bash', { command: 'git status' }), true);
    assert.equal(ok(only(['commands', 'change']), 'Bash', { command: 'git commit -m x' }), true);
    assert.equal(ok(only(['commands', 'read']), 'Bash', { command: 'git diff' }), true);
    const content = { pattern: 'a', path: WT, output_mode: 'content' };
    assert.equal(ok(only(['search']), 'Grep', content), false);
    assert.equal(ok(only(['search', 'read']), 'Grep', content), true);
  });

  it('a pilot that only runs tests may install the packages they need, and nothing else', () => {
    const p = pilot('reviewer');
    assert.equal(ok(p, 'Bash', { command: 'npm ci --offline --ignore-scripts' }), true);
    for (const command of ['npm ci --offline', 'npm run testify', 'node tools/a.mjs', 'npm test\nnpm run lint'])
      assert.equal(ok(p, 'Bash', { command }), false, command);
  });

  it('starts no program that cannot keep the rights, nor a pilot with none', () => {
    const start = (kind: 'claude' | 'codex' | 'opencode', rights: string[]) => () =>
      buildAgentCommand(kind, { prompt: 'x', worktree: WT, model: 'm', pilot: { name: 'X', rights } });
    assert.throws(start('codex', ['read', 'search']), /rights/);
    assert.throws(start('opencode', ['read']), /rights/);
    assert.throws(start('claude', []), /rights/);
    assert.throws(start('claude', ['read', 'everything']), /rights/);
    assert.doesNotThrow(start('codex', ['read', 'search', 'change', 'commands', 'tests']));
  });

  it('the hook refuses every call when it cannot read the pilot', { skip: process.platform === 'win32' }, () => {
    const hook = join(import.meta.dirname, '..', 'src', 'job-command-hook.ts');
    const answer = (pilot: string, tool: string, input: object) => {
      const out = spawnSync(process.execPath, [hook, WT, pilot], {
        input: JSON.stringify({ tool_name: tool, tool_input: input }),
        encoding: 'utf8',
      });
      return out.status === 0 ? JSON.parse(out.stdout).hookSpecificOutput?.permissionDecision : 'deny';
    };
    const read = { file_path: `${WT}/a.ts` };
    for (const bad of ['', '{', 'null', '{"name":"X"}', '{"name":"X","rights":"read"}'])
      assert.equal(answer(bad, 'Read', read), 'deny', bad);
    const reads = JSON.stringify({ name: 'X', rights: ['read', 'change'] });
    assert.equal(answer(reads, 'Read', read), 'allow');
    assert.equal(answer(reads, 'Bash', { command: 'npm test' }), 'deny');
    assert.equal(answer(reads, 'Edit', read), undefined, 'the program’s own rules decide');
  });

  it(
    'what the commands of a pilot without the right to change run cannot change the project or commit',
    {
      skip: process.platform === 'win32',
    },
    () => {
      const base = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-pilot-rights-')));
      try {
        const repo = join(base, 'repo');
        const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { stdio: 'pipe' });
        execFileSync('git', ['init', '-q', '-b', 'main', repo]);
        mkdirSync(join(repo, 'src'));
        writeFileSync(join(repo, 'src', 'a.ts'), '1');
        git('add', '-A');
        git('-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'commit', '-q', '-m', 'init');
        const job = join(base, 'repo.worktrees', 'job-x');
        git('worktree', 'add', '-q', '-b', 'coding/x', job);
        detachJobHead(job);
        mkdirSync(join(job, 'node_modules'));
        const common = join(repo, '.git');
        const may = (rights: string[], path: string) => {
          const { allowWrite, denyWrite } = JSON.parse(jobCliSettings(job, { name: 'X', rights })).sandbox.filesystem;
          const inside = (of: string[]) => of.some((d) => !relative(d, path).startsWith('..'));
          return inside([...allowWrite, common]) && !inside(denyWrite);
        };
        const own = join(common, 'nerv-runs', 'job-x');
        for (const path of [
          join(job, 'src', 'a.ts'),
          join(job, '.git'),
          join(own, 'HEAD'),
          join(own, 'objects', 'ab'),
        ]) {
          assert.equal(may(['tests'], path), false, path);
          assert.equal(may(['commands'], path), false, path);
        }
        assert.equal(may(['tests', 'change'], join(job, 'src', 'a.ts')), true);
        assert.equal(may(['tests', 'change'], join(own, 'HEAD')), true);
        assert.equal(may(['tests'], join(job, 'node_modules', 'a')), true, 'its packages can be installed');
      } finally {
        rmSync(base, { recursive: true, force: true });
      }
    },
  );

  it('the settings offer no pilot whose program cannot keep its rights, and say why', () => {
    const home = mkdtempSync(join(tmpdir(), 'nerv-pilots-'));
    const store = new Store(join(home, 'nerv.sqlite'), undefined, { home });
    try {
      writeFileSync(join(home, 'config.json'), JSON.stringify({ codingPilots: { scout: { runner: 'codex' } } }));
      const { codingPilots: told } = store.doctor() as { codingPilots: ReturnType<typeof codingPilots> };
      assert.ok(!told.pilots.some((p) => p.id === 'scout'));
      assert.deepEqual(
        told.refused.map((r) => r.id),
        ['scout'],
      );
    } finally {
      store.close();
      rmSync(home, { recursive: true, force: true });
    }
  });
});
