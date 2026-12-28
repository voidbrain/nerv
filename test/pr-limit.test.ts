// B-516-T15: why `gh pr create` failed: gh's own words, never the command's arguments or the PR's text, and GitHub's
// request limit told apart from a refusal, with when it renews. A fake gh; invented data only.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { defaultPrOpener } from '../src/coding-job.ts';
import { limitTryAt } from '../src/pr-limit.ts';

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

/** The headers of GitHub's answer to a small question of ours. */
const quota = (remaining: number, reset: number) =>
  `HTTP/2.0 200 OK\nX-Ratelimit-Limit: 5000\nX-Ratelimit-Remaining: ${remaining}\nX-Ratelimit-Reset: ${reset}\n\n{}\n`;

/**
 * What opening a PR throws, with a gh that says `stderr` to `pr create`, `answer` to a GraphQL question and `open` as
 * the branch's open PR; `api rate_limit`, which was seen to be wrong, says that all is left.
 */
function refused(stderr: string, answer = '', open = ''): string {
  const root = mkdtempSync(join(tmpdir(), 'nerv-pr-limit-'));
  dirs.push(root);
  execFileSync('git', ['init', '-q', '-b', 'main', join(root, 'repo')]);
  const bin = join(root, 'bin');
  mkdirSync(bin);
  writeFileSync(join(root, 'stderr'), stderr);
  writeFileSync(join(root, 'answer'), answer);
  writeFileSync(
    join(bin, 'gh'),
    `#!/bin/sh
case "$1 $2" in
  'api graphql') cat '${root}/answer'; exit 1;;
  'api rate_limit') echo 9999999999; exit 0;;
  'api repos/'*) echo '${open}'; exit 0;;
esac
cat '${root}/stderr' >&2
exit 1
`,
  );
  chmodSync(join(bin, 'gh'), 0o755);
  const saved = process.env.PATH;
  process.env.PATH = `${bin}:${saved}`;
  try {
    return defaultPrOpener(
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
    assert.equal(limitTryAt(said, 1), null, 'a refusal is no limit');
  });

  it('hides a secret in what gh said, and says so when gh said nothing', () => {
    assert.doesNotMatch(refused(`bad token ghp_${'inventedINVENTED0123456789ABCD'}`), /ghp_/);
    assert.equal(refused(''), 'gh pr create failed: gh did not say why (exit code 1)');
  });

  it("names GitHub's request limit and when it renews, as GitHub's own answer says", () => {
    const reset = Math.floor(Date.now() / 1000) + 1200;
    const said = refused('GraphQL: API rate limit already exceeded for user ID 1.', quota(0, reset));
    const at = new Date(reset * 1000).toISOString();
    assert.equal(said, `gh pr create failed: GitHub's request limit is used up, and it renews at ${at}`);
    for (const tries of [1, 2, 3, 4]) assert.equal(limitTryAt(said, tries)?.toISOString(), at);
    assert.equal(limitTryAt(said, 5), null, 'not without an end');
  });

  // GitHub answers from two counts that renew at different times: the one that refused may be used up for a whole hour.
  it('waits a little, then longer, past a whole hour, when the answer says that requests are left', () => {
    const said = refused(
      'You have exceeded a secondary rate limit.',
      quota(3833, Math.floor(Date.now() / 1000) + 1200),
    );
    assert.match(said, /^gh pr create failed: GitHub refused it for its request limit, with requests left, at \S+Z$/);
    const waits = [1, 2, 3, 4].map((n) => Math.round((limitTryAt(said, n)!.getTime() - Date.now()) / 60_000));
    assert.deepEqual(waits, [1, 3, 10, 60]);
    assert.equal(limitTryAt(said, 5), null, 'not without an end');
  });

  it('takes an hour when GitHub does not say when, or names a time gone by', () => {
    for (const answer of ['', quota(0, 1000), 'HTTP/2.0 502 Bad Gateway\n\n']) {
      const at = limitTryAt(refused('API rate limit exceeded', answer), 1)!;
      assert.ok(Math.abs(at.getTime() - Date.now() - 3_600_000) < 60_000, answer);
    }
  });

  it('names the PR when the refused call opened it after all', () => {
    const url = 'https://github.com/invented/sample/pull/7';
    assert.equal(refused('API rate limit exceeded', quota(0, 1), url), url);
  });
});
