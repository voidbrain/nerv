// B-651-T05 (owner 2026-12-30, "yes open draft without asking"): a queue job's push with files that the harness lists
// opens its pull request as a draft with no card. Across the join: the Store, a bare origin, a fake agent and a fake gh.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { A1, ownerSaves, setup } from './fixtures/queue-grant.ts';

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
  },
);
