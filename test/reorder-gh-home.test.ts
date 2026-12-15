// B-423-T01: an approved reorder failed at `gh pr create` with "gh auth login" although gh was signed in. The gated
// action runs in the scheduler (nervous) process, forked with a small environment (PATH and LANG only, no HOME), and gh
// finds its sign-in (hosts.yml, keyring account) only under HOME. The join: Runtime -> scheduler process -> Orange card
// -> approve -> openReorderPr -> defaultPrOpener -> gh, with a fake gh that behaves like the real one without HOME.
// No token is read or passed by NERV: gh reads its own sign-in. Neutral invented data.
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { mkdtempSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { toolDirs } from '../src/coding-job.ts';
import { Runtime } from '../src/runtime.ts';
import { fakeLiveIndexOrder, makeFakeCoordinator, writeSolutionHome } from './fixtures/solution-order.ts';

const MOVED = ['beta:F-002', 'alpha:F-001', 'alpha:F-003'];
const PR_URL = 'https://github.com/example/solution/pull/9';
const SIGN_IN = 'To get started with GitHub CLI, please run:  gh auth login';

describe('B-423 the reorder PR is opened by a gh that finds its sign-in from the scheduler process', () => {
  const roots: string[] = [];
  after(() => {
    while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true });
  });

  // `signedIn`: whether the fake gh has a sign-in under HOME; it records the HOME and token variables it was given.
  async function approveReorder(signedIn: boolean) {
    const fake = makeFakeCoordinator();
    roots.push(fake.root);
    const home = writeSolutionHome(fake.root, fake.checkout);
    const bin = join(fake.root, 'fake-bin');
    mkdirSync(bin);
    const seen = join(fake.root, 'gh-seen');
    writeFileSync(
      join(bin, 'gh'),
      [
        '#!/bin/sh',
        `printf 'HOME=%s\\nGH_TOKEN=%s\\nGITHUB_TOKEN=%s\\n' "$HOME" "\${GH_TOKEN:+set}" "\${GITHUB_TOKEN:+set}" > '${seen}'`,
        `if [ -z "$HOME" ] || [ ${signedIn ? 0 : 1} = 1 ]; then echo '${SIGN_IN}' >&2; exit 4; fi`,
        `echo ${PR_URL}`,
      ].join('\n') + '\n',
    );
    chmodSync(join(bin, 'gh'), 0o755);
    const savedPath = process.env.PATH;
    process.env.PATH = `${bin}:${savedPath ?? ''}`;
    let runtime: Runtime | undefined;
    try {
      runtime = new Runtime(join(home, 'nerv.sqlite'), undefined, home);
      await runtime.ready();
      const view = fakeLiveIndexOrder(fake.checkout);
      if (view.state !== 'ready') throw new Error('order not ready');
      const act = await runtime.act({
        request: 'Reorder the solution order',
        tool: 'solution.reorder_pr',
        args: { refs: MOVED, base: view.base, deps: {} },
        stage: 'production',
      });
      assert.equal(act.outcome, 'approval');
      const decided = await runtime.decide(act.approvalId!, 'approve', 'api');
      const events = JSON.stringify(await runtime.events(act.sortieId, 0, 50));
      return { decided, events, seen: readFileSync(seen, 'utf8') };
    } finally {
      process.env.PATH = savedPath;
      await runtime?.close();
    }
  }

  it(
    'gh gets the user home and no token variable, and the PR opens',
    { skip: process.platform === 'win32' },
    async () => {
      const { decided, events, seen } = await approveReorder(true);
      assert.match(seen, new RegExp(`^HOME=${userInfo().homedir}$`, 'm'), 'gh runs with the user home');
      assert.match(seen, /^GH_TOKEN=$/m, 'no GH_TOKEN reaches gh from NERV');
      assert.match(seen, /^GITHUB_TOKEN=$/m, 'no GITHUB_TOKEN reaches gh from NERV');
      assert.equal(decided.error, undefined);
      assert.equal((decided.result as { prUrl: string }).prUrl, PR_URL);
      assert.match(events, new RegExp(PR_URL.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&')), 'the events name the PR');
    },
  );

  it('a gh that is not signed in keeps its plain sign-in message', { skip: process.platform === 'win32' }, async () => {
    const { decided } = await approveReorder(false);
    assert.match(String(decided.error), /gh auth login/);
  });
});

// Security review of #1806: every gh call that runs in the scheduler process gets the user home, not only the reorder's.
describe('B-423 other gh calls from the scheduler process find the sign-in too', () => {
  const HEAD = 'c'.repeat(40);

  it(
    'an approved Update from main runs gh pr view and gh api with the user home',
    { skip: process.platform === 'win32' },
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'nerv-b423-update-'));
      const bin = join(root, 'bin');
      mkdirSync(bin);
      const seen = join(root, 'gh-seen');
      const prJson = JSON.stringify({
        state: 'OPEN',
        isDraft: false,
        isCrossRepository: false,
        mergeable: 'MERGEABLE',
        mergeStateStatus: 'BEHIND',
        headRefOid: HEAD,
        headRefName: 'feature/invented',
        baseRefName: 'main',
        headRepositoryOwner: { login: 'voidbrain' },
        statusCheckRollup: [],
      });
      writeFileSync(join(root, 'pr.json'), prJson);
      writeFileSync(
        join(bin, 'gh'),
        [
          '#!/bin/sh',
          `printf '%s %s\\n' "$1" "$HOME" >> '${seen}'`,
          `if [ -z "$HOME" ]; then echo '${SIGN_IN}' >&2; exit 4; fi`,
          `if [ "$1" = pr ]; then cat '${join(root, 'pr.json')}'; else echo '{"message":"Updating pull request branch."}'; fi`,
        ].join('\n') + '\n',
      );
      chmodSync(join(bin, 'gh'), 0o755);
      writeFileSync(
        join(root, 'config.json'),
        JSON.stringify({ codingRepos: [{ id: 'alpha', localPath: '/invented/alpha', defaultBranch: 'main' }] }),
      );
      const savedPath = process.env.PATH;
      process.env.PATH = `${bin}:${savedPath ?? ''}`;
      const runtime = new Runtime(join(root, 'nerv.sqlite'), undefined, root);
      try {
        await runtime.ready();
        runtime.liveIndexGraph = async () =>
          ({ state: 'ready', graph: { repos: [{ id: 'alpha' }] } }) as Awaited<ReturnType<Runtime['liveIndexGraph']>>;
        const act = await runtime.act({
          request: 'update it',
          tool: 'github.update_branch',
          args: { repo: 'alpha', pr: 7, head: HEAD },
        });
        assert.equal(act.outcome, 'approval');
        writeFileSync(seen, '');
        const decided = await runtime.decide(act.approvalId!, 'approve', 'api');
        assert.equal(decided.error, undefined);
        const lines = readFileSync(seen, 'utf8').trim().split('\n');
        assert.deepEqual(
          lines,
          [`pr ${userInfo().homedir}`, `api ${userInfo().homedir}`],
          'both gh calls of the approved action ran with the user home',
        );
      } finally {
        process.env.PATH = savedPath;
        await runtime.close();
        rmSync(root, { recursive: true, force: true });
      }
    },
  );

  it('the known tool folders include the user home ones when HOME is unset', () => {
    const saved = process.env.HOME;
    delete process.env.HOME;
    try {
      assert.ok(toolDirs().includes(join(userInfo().homedir, '.local', 'bin')));
    } finally {
      process.env.HOME = saved;
    }
  });
});
