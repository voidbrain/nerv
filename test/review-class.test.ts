// F-241-T01: a PR's review class from its changed files, with NERV's own .harness.json globs. Neutral invented paths.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { prReviewClass, reviewClass, reviewGlobs, type ReviewClass } from '../src/review-class.ts';

const verification = JSON.parse(readFileSync('.harness.json', 'utf8')).verification;
const globs = reviewGlobs(verification)!;

describe('reviewClass (F-241-T01)', () => {
  const table: [string, string[], ReviewClass][] = [
    ['records only', ['docs/work/records/F-241.md', 'docs/work/tasks/F-241-T01.json'], 'none'],
    ['docs and notes only', ['docs/agents/pull-requests.md', 'README.md'], 'none'],
    ['a lockfile bump', ['package-lock.json'], 'quick'],
    ['behaviour code', ['src/pr-state.ts', 'docs/work/records/F-241.md'], 'design'],
    ['frontend code', ['web/src/app/river.ts'], 'design'],
    ['a new unmapped file', ['scripts/new-thing.sh'], 'design'],
    ['git and jobs', ['src/lander.ts'], 'security'],
    ['approvals and grants', ['src/ledger.ts', 'docs/x.md'], 'security'],
    ['Telegram and outside messages', ['src/telegram.ts'], 'security'],
    ['auth and tokens', ['src/native-auth.ts'], 'security'],
    ['sandbox', ['src/sandbox.ts'], 'security'],
    ['lifecycle and updates', ['src/lifecycle.ts'], 'security'],
    ["server.ts's routes in files of their own", ['src/server-routes-owner.ts'], 'security'],
    ['harness files', ['.harness.json'], 'security'],
    ['a workflow', ['.github/workflows/ci.yml'], 'security'],
    ['a tool', ['tools/verification.mjs'], 'security'],
    ['the strictest wins', ['package-lock.json', 'src/pr-state.ts', 'src/lander.ts'], 'security'],
    ['no files', [], 'none'],
  ];
  for (const [name, files, want] of table) it(name, () => assert.equal(reviewClass(files, globs), want));

  it('reuses the verification risk list: every risk glob that is not a lockfile is security', () => {
    for (const glob of verification.risk as string[]) {
      const file = glob.replaceAll('**', 'x/y').replaceAll('*', 'z');
      if (file.endsWith('package-lock.json')) continue;
      assert.equal(reviewClass([file], globs), 'security', glob);
    }
  });

  it('refuses settings without the risk and documentation globs', () => {
    assert.equal(reviewGlobs({ risk: [] }), null);
    assert.equal(reviewGlobs(null), null);
  });

  it('classes a PR with these globs; files git could not list are security', () => {
    assert.equal(prReviewClass(['docs/a.md']), 'none');
    assert.equal(prReviewClass(['src/telegram.ts']), 'security');
    assert.equal(prReviewClass(null), 'security');
  });
});
