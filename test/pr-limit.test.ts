// B-516-T15: why `gh pr create` failed: gh's own words, never the command's arguments or the PR's text, and GitHub's
// request limit told apart from a refusal, with when it renews. A fake gh; invented data only.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { defaultPrOpener } from '../src/coding-job.ts';
import { limitRenewsAt } from '../src/pr-limit.ts';

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

/** What opening a PR throws, with a gh that says `stderr` to `pr create` and `reset` to `api rate_limit`. */
function refused(stderr: string, reset = ''): string {
  const root = mkdtempSync(join(tmpdir(), 'nerv-pr-limit-'));
  dirs.push(root);
  execFileSync('git', ['init', '-q', '-b', 'main', join(root, 'repo')]);
  const bin = join(root, 'bin');
  mkdirSync(bin);
  writeFileSync(join(root, 'stderr'), stderr);
  const api = reset ? `echo '${reset}'; exit 0` : 'exit 1';
  writeFileSync(join(bin, 'gh'), `#!/bin/sh\nif [ "$1" = api ]; then ${api}; fi\ncat '${root}/stderr' >&2\nexit 1\n`);
  chmodSync(join(bin, 'gh'), 0o755);
  const saved = process.env.PATH;
  process.env.PATH = `${bin}:${saved}`;
  try {
    defaultPrOpener(
      {
        repoPath: join(root, 'repo'),
        branch: 'coding/x',
        baseBranch: 'main',
        title: 'An invented title',
        body: 'A long invented body. '.repeat(100),
      },
      [],
    );
  } catch (e) {
    return (e as Error).message;
  } finally {
    process.env.PATH = saved;
  }
  assert.fail('gh refused, so the opener throws');
}

describe('B-516-T15 why a PR did not open', { skip: process.platform === 'win32' }, () => {
  it("is the command's name and what gh said, with no argument and no text of the PR", () => {
    const said = refused(
      'pull request create failed: GraphQL: No commits between main and coding/x (createPullRequest)\n',
    );
    assert.equal(
      said,
      'gh pr create failed: pull request create failed: GraphQL: No commits between main and coding/x (createPullRequest)',
    );
    assert.equal(limitRenewsAt(said), null, 'a refusal is no limit');
  });

  it('hides a secret in what gh said, and says so when gh said nothing', () => {
    assert.doesNotMatch(refused(`bad token ghp_${'inventedINVENTED0123456789ABCD'}`), /ghp_/);
    assert.equal(refused(''), 'gh pr create failed: gh did not say why (exit code 1)');
  });

  it("names GitHub's request limit and when it renews", () => {
    const reset = Math.floor(Date.now() / 1000) + 1200;
    const said = refused('GraphQL: API rate limit already exceeded for user ID 1.', String(reset));
    const at = new Date(reset * 1000).toISOString();
    assert.equal(said, `gh pr create failed: GitHub's request limit is used up, and it renews at ${at}`);
    assert.equal(limitRenewsAt(said)?.toISOString(), at);
  });

  it('takes an hour when GitHub does not say when, or names a time gone by', () => {
    for (const reset of ['', '1000', 'not a number']) {
      const at = limitRenewsAt(refused('You have exceeded a secondary rate limit.', reset))!;
      assert.ok(Math.abs(at.getTime() - Date.now() - 3_600_000) < 60_000, reset);
    }
  });
});
