// F-191-T09, review of #2915: before a push onto an open PR's own branch NERV reads that PR, so the branch, the base and
// the repository are the ones the owner's card names. A bare remote and a stand-in gh on PATH; invented PRs.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { pushBranchAndOpenPr } from '../src/coding-job.ts';

const PR = 'https://github.com/voidbrain/alpha/pull/90';
const dirs: string[] = [];
const path = process.env.PATH;
afterEach(() => {
  process.env.PATH = path;
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function world(pr: Record<string, unknown> | null = {}, defaultBranch = 'main') {
  const root = mkdtempSync(join(tmpdir(), 'nerv-push-pr-'));
  dirs.push(root);
  const remote = join(root, 'remote.git');
  const repo = join(root, 'alpha');
  execFileSync('git', ['init', '-q', '--bare', '-b', defaultBranch, remote]);
  execFileSync('git', ['init', '-q', '-b', defaultBranch, repo]);
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', repo, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...args], {
      encoding: 'utf8',
      stdio: 'pipe',
    }).trim();
  const commit = (name: string) => {
    writeFileSync(join(repo, name), `${name}\n`);
    git('add', '.');
    git('commit', '-qm', name);
    return git('rev-parse', 'HEAD');
  };
  git('remote', 'add', 'origin', remote);
  commit('base');
  git('push', '-q', 'origin', defaultBranch);
  git('checkout', '-q', '-b', 'feature');
  const first = commit('feature');
  git('push', '-q', 'origin', 'feature');
  const bin = join(root, 'bin');
  mkdirSync(bin);
  const answer = {
    url: PR,
    state: 'OPEN',
    isDraft: false,
    isCrossRepository: false,
    headRefOid: first,
    baseRefName: 'main',
    headRefName: 'feature',
    headRepositoryOwner: { login: 'voidbrain' },
    ...pr,
  };
  writeFileSync(
    join(bin, 'gh'),
    pr === null
      ? '#!/bin/sh\necho "no answer" >&2\nexit 1\n'
      : `#!/bin/sh\n[ "$1 $2 $3" = "pr view ${PR}" ] || exit 1\ncat <<'J'\n${JSON.stringify(answer)}\nJ\n`,
  );
  chmodSync(join(bin, 'gh'), 0o755);
  process.env.PATH = bin + delimiter + path;
  let opened = 0;
  return {
    git,
    commit,
    first,
    opened: () => opened,
    remoteHead: (branch: string) => git('ls-remote', remote, `refs/heads/${branch}`).split('\t')[0],
    deleteRemote: (branch: string) => git('push', '-q', 'origin', '--delete', branch),
    push: (extra: Record<string, unknown> = {}) =>
      pushBranchAndOpenPr(
        {
          worktreePath: repo,
          repoPath: repo,
          branch: 'feature',
          baseBranch: 'main',
          title: 'Resolve the conflict',
          head: git('rev-parse', 'HEAD'),
          existingPrUrl: PR,
          ...extra,
        },
        () => {
          opened++;
          return 'https://github.com/voidbrain/alpha/pull/91';
        },
      ),
  };
}

describe('F-191-T09 a push onto an existing PR checks that PR first', { skip: process.platform === 'win32' }, () => {
  it('pushes a fast-forward onto the branch of the PR the card names, and opens none', () => {
    const w = world();
    const head = w.commit('resolved');
    assert.deepEqual(w.push(), { branch: 'feature', remote: 'origin', prUrl: PR, head });
    assert.equal(w.remoteHead('feature'), head);
    assert.equal(w.opened(), 0);
  });

  const refused: [string, Record<string, unknown> | null, RegExp][] = [
    ['another PR’s branch', { headRefName: 'other' }, /not the pull request of/],
    ['a PR that is merged', { state: 'MERGED' }, /not open/],
    ['a PR that is closed', { state: 'CLOSED' }, /not open/],
    ['a draft', { isDraft: true }, /draft/],
    ['a PR from a fork', { isCrossRepository: true, headRepositoryOwner: { login: 'passer-by' } }, /own branch/],
    ['a PR that goes to another base', { baseRefName: 'release' }, /does not go to main/],
    ['a PR whose head is not the remote branch', { headRefOid: 'a'.repeat(40) }, /another head/],
    ['a PR gh cannot read', null, /could not be checked/],
  ];
  for (const [what, pr, why] of refused)
    it(`refuses ${what}: the remote stays`, () => {
      const w = world(pr);
      w.commit('resolved');
      assert.throws(() => w.push(), why);
      assert.equal(w.remoteHead('feature'), w.first);
      assert.equal(w.opened(), 0);
    });

  it('does not bring back a branch that is gone from the remote', () => {
    const w = world();
    w.deleteRemote('feature');
    w.commit('resolved');
    assert.throws(() => w.push(), /another head/);
    assert.equal(w.remoteHead('feature'), '');
  });

  it('never pushes to the remote’s default branch, whatever its name', () => {
    const w = world({ headRefName: 'trunk', baseRefName: 'release' }, 'trunk');
    w.git('checkout', '-q', 'trunk');
    const before = w.remoteHead('trunk');
    w.commit('on trunk');
    assert.throws(() => w.push({ branch: 'trunk', baseBranch: 'release' }), /default branch|base branch|remote/);
    assert.equal(w.remoteHead('trunk'), before);
  });

  it('takes only the name of a remote: git never reads the card’s remote as an option, a command or a URL', () => {
    for (const remote of ['--upload-pack=touch MADE; false', 'ext::sh -c touch% MADE', '../remote.git']) {
      const w = world();
      w.commit('resolved');
      const made = join(dirs.at(-1)!, 'made');
      assert.throws(() => w.push({ remote: remote.replace('MADE', made) }), /name of a remote/);
      assert.equal(existsSync(made), false, 'no command of the card ran');
      assert.equal(w.remoteHead('feature'), w.first);
    }
  });

  it('an empty or foreign URL is refused, never read as a new PR', () => {
    for (const existingPrUrl of ['', ' ', 'https://github.com/passer-by/alpha/pull/90', `${PR}/files`]) {
      const w = world();
      w.commit('resolved');
      assert.throws(() => w.push({ existingPrUrl }), /existingPrUrl/);
      assert.equal(w.remoteHead('feature'), w.first);
      assert.equal(w.opened(), 0);
    }
  });
});
