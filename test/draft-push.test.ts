// B-651-T05 (owner 2026-12-30, "yes open draft without asking"): a queue job's push with files that the harness lists
// opens its pull request as a draft with no card. Across the join: the Store, a bare origin, a fake agent and a fake gh.
import assert from 'node:assert/strict';
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { protectedPushFiles } from '../src/coding-job.ts';
import { draftCovers } from '../src/draft-push.ts';
import { A1, git, ownerSaves, setup } from './fixtures/queue-grant.ts';

describe(
  'B-651-T05 files that the harness lists open a draft with no card',
  { skip: process.platform === 'win32' },
  () => {
    const harness = JSON.stringify({
      copied: { 'tools/guard.mjs': 'core/tools/guard.mjs' },
      forked: { 'tools/forked-check.mjs': 'core/tools/forked-check.mjs' },
      adapted: { 'AGENTS.md': 'core/AGENTS.md' },
    });
    const github = { visibility: 'public', drafts: [] as boolean[] };
    const pushes = async (h: ReturnType<typeof setup>) => {
      h.queues.freeze(1, [A1]);
      await h.supervisor.tick();
      ownerSaves(h);
      await h.supervisor.tick();
      await h.settled();
      return h.of('coding.push_pr')[0]!;
    };
    for (const path of ['tools/guard.mjs', 'tools/forked-check.mjs', 'AGENTS.md'])
      it(`B-651-T05 a job that edits ${path}: its pull request opens as a draft with no card`, async () => {
        const h = setup({ agentFile: path, baseFiles: { '.harness.json': harness }, github });
        const push = await pushes(h);
        assert.equal(push.decision, 'approve');
        assert.match(String(push.source), /^grant:/);
        assert.equal(push.args.draft, true, 'the approved push itself says draft');
        assert.deepEqual(
          h.opened.map((o) => o.draft),
          [true],
        );
      });
    it('B-651-T05 the draft holds also where the job moved the local copy of main, which would hide its files', async () => {
      const h = setup({
        agentFile: 'tools/guard.mjs',
        baseFiles: { '.harness.json': harness },
        agentForgeBase: true,
        github,
      });
      assert.equal((await pushes(h)).decision, 'approve');
      assert.deepEqual(
        h.opened.map((o) => o.draft),
        [true],
      );
    });
    const covers = (files: string[]) =>
      draftCovers(
        async (args) => (args.some((a) => a.includes('/pulls?')) ? '[]' : 'public'),
        'alpha',
        { branch: 'coding/a' },
        files,
      );
    const lists = JSON.stringify({
      copied: ['tools/guard.mjs', 'docs/archive/README.md', '.github/x.yml', 'package-lock.json'],
    });
    for (const [what, files, says] of [
      ['a workflow beside it', ['tools/guard.mjs', '.github/workflows/ci.yml'], github],
      ['a listed file in .github/', ['.github/x.yml'], github],
      ['.harness.json beside it', ['tools/guard.mjs', '.harness.json'], github],
      ['.claude/settings.json beside it', ['tools/guard.mjs', '.claude/settings.json'], github],
      ['a folder of agy beside it', ['tools/guard.mjs', 'one/.agents/hooks.json'], github],
      ['a listed file that lands unread as a record', ['tools/guard.mjs', 'docs/archive/README.md'], github],
      ['a listed lockfile', ['package-lock.json'], github],
      ['a repository that may have no drafts', ['tools/guard.mjs'], { ...github, visibility: 'private' }],
      ['a branch whose pull request is no draft', ['tools/guard.mjs'], { ...github, drafts: [false] }],
      ['a branch that has a draft already', ['tools/guard.mjs'], { ...github, drafts: [true] }],
      ['a GitHub that does not answer', ['tools/guard.mjs'], undefined],
    ] as const)
      it(`B-651-T05 still asks: ${what}`, async () => {
        const h = setup({
          agentCommits: [Object.fromEntries(files.map((f) => [f, 'b\n']))],
          baseFiles: { '.harness.json': lists },
          ...(says ? { github: says } : {}),
        });
        const push = await pushes(h);
        assert.equal(push.decision, null, 'the push waits for the owner');
        assert.deepEqual(h.opened, []);
      });

    // Files that make a program fetch or run something, listed or not, in any folder.
    for (const [what, files] of [
      [
        'packages',
        ['package.json', 'web/package.json', 'web/.npmrc', 'a/yarn.lock', 'pyproject.toml', 'Package.swift'],
      ],
      [
        'build and test settings',
        ['eslint.config.mjs', 'web/vite.config.ts', '.prettierrc', '.prettierrc.json', 'angular.json'],
      ],
      ['git settings', ['.gitattributes', '.gitmodules', '.husky/pre-commit']],
      [
        'programs an agent or an editor starts',
        ['.claude/agents/a.md', 'tools/mcp-catalog.json', '.mcp.json', '.vscode/extensions.json'],
      ],
      ['the same in other letters', ['Package.JSON', '.NPMRC', '.Claude/agents/a.md']],
    ] as const)
      for (const file of files)
        it(`B-651-T05 still asks: ${what}: ${file}`, async () => {
          assert.equal(await covers(['tools/guard.mjs', file]), false);
        });
    it('B-651-T05 the plain ones need no card', async () => {
      const plain = ['tools/check-rules.mjs', 'tools/harness-files.json', 'CLAUDE.md', 'docs/agents/claims.md'];
      assert.equal(await covers([...plain, '.editorconfig', '.gitignore', '.prettierignore', 'src/a.ts']), true);
    });
    it('B-651-T05 a package file that the harness does not list asks too, beside a listed file', async () => {
      const h = setup({
        agentCommits: [{ 'tools/guard.mjs': 'b\n', 'web/package.json': '{}\n' }],
        baseFiles: { '.harness.json': lists },
        github,
      });
      assert.equal((await pushes(h)).decision, null);
    });

    const settings = { '.harness.json': lists, '.claude/agents/a.md': 'a\n' };
    const linked = (w: string) => {
      rmSync(join(w, '.claude'), { recursive: true });
      mkdirSync(join(w, 'lib/c'), { recursive: true });
      writeFileSync(join(w, 'lib/c/settings.json'), '{}\n');
      symlinkSync('lib/c', join(w, '.claude'));
      git(w, 'add', '-A');
      git(w, 'commit', '-qm', 'link');
    };
    const module = (w: string) => {
      git(w, 'rm', '-rq', '.claude');
      const id = git(w, 'rev-parse', 'HEAD').trim();
      git(w, 'update-index', '--add', '--cacheinfo', `160000,${id},.claude`);
      git(w, 'commit', '-qm', 'module');
    };
    for (const [what, agentDoes] of [
      ['a link', linked],
      ['a submodule', module],
    ] as const)
      for (const list of [lists, JSON.stringify({ copied: ['.claude/agents/a.md'] })])
        it(`B-651-T05 still asks: .claude as ${what}${list === lists ? '' : ', its files listed'}`, async () => {
          const h = setup({ agentDoes, baseFiles: { ...settings, '.harness.json': list }, github });
          assert.equal((await pushes(h)).decision, null);
          assert.deepEqual(h.opened, []);
        });
    it('B-651-T05 .claude itself, and its settings and the others in any letters, are guarded', () => {
      const odd = [
        '.claude',
        '.CLAUDE',
        '.Claude/Settings.json',
        '.claude/\u017fettings.json',
        '.github',
        '.Harness.json',
      ];
      assert.deepEqual(protectedPushFiles([...odd, 'src/.claude.ts', 'docs/claude/a.md'], null), odd);
      assert.deepEqual(protectedPushFiles(['tools/Guard.mjs'], lists), ['tools/Guard.mjs']);
    });
  },
);
