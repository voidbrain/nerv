// F-241-T01: a PR's review class from its changed files, with NERV's own .harness.json globs. Neutral invented paths.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  hoursChanged,
  isRecord,
  prReviewClass,
  reviewClass,
  reviewGlobs,
  type ChangedFile,
  type ReviewClass,
} from '../src/review-class.ts';

const verification = JSON.parse(readFileSync('.harness.json', 'utf8')).verification;
const globs = reviewGlobs(verification)!;

describe('reviewClass (F-241-T01)', () => {
  const table: [string, string[], ReviewClass][] = [
    ['records only', ['docs/work/records/F-241.md', 'docs/work/tasks/F-241-T01.json'], 'none'],
    ['an archived record', ['docs/archive/2030/F-241.md'], 'none'],
    ['a procedure', ['docs/agents/pull-requests.md'], 'design'],
    ['a decision', ['docs/decisions/standing-decisions.md'], 'design'],
    ['a list the rules read', ['docs/rules-enforced.json'], 'design'],
    ['a page for people', ['README.md'], 'design'],
    ['a path that leaves the records', ['docs/work/../agents/a.md'], 'design'],
    ['records with one procedure', ['docs/work/records/F-241.md', 'docs/agents/a.md'], 'design'],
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

  it('a project whose own list calls a harness file, or its records, risky keeps them so', () => {
    const own = { risk: ['docs/work/gate.json', 'rules/**'], documentation: ['docs/**', 'rules/**'] };
    assert.equal(reviewClass(['docs/work/gate.json'], own), 'security');
    assert.equal(reviewClass(['rules/a.md'], own), 'security');
    assert.equal(reviewClass(['docs/work/a.md'], own), 'none');
  });

  it('refuses settings without the risk and documentation globs', () => {
    assert.equal(reviewGlobs({ risk: [] }), null);
    assert.equal(reviewGlobs(null), null);
  });

  it('classes a PR with these globs; files git could not list are security', () => {
    assert.equal(prReviewClass(['docs/work/a.md']), 'none');
    assert.equal(prReviewClass(['src/telegram.ts']), 'security');
    assert.equal(prReviewClass(null), 'security');
  });
});

describe('the hours of a backlog are read before they land (F-258-T10)', () => {
  const patch = (from: number, to: number, more = '') =>
    `@@ -9,7 +9,7 @@\n${more}   "effort": {\n-    "agentHours": ${from}\n+    "agentHours": ${to}\n   },`;
  const closes = '-  "status": "implemented",\n+  "status": "closed",\n';
  const steps = (n: number, one: Partial<ChangedFile>): ChangedFile[] =>
    Array.from({ length: n }, (_, i) => ({ filename: `docs/work/tasks/F-001-T${i}.json`, status: 'modified', ...one }));

  it('an estimate proposal and its review are no records, wherever a closing asks', () => {
    for (const file of ['docs/work/hours-reviews/0a1b.json', 'docs/work/hours-proposals/0a1b.json']) {
      assert.equal(isRecord(file), false);
      assert.equal(reviewClass(['docs/work/tasks/F-001-T01.json', file], globs), 'design');
    }
  });

  it('counts the steps whose hours change, and not a closing or a new step', () => {
    assert.equal(hoursChanged(steps(6, { patch: patch(4, 1) })), 6);
    assert.equal(hoursChanged(steps(6, { patch: patch(4, 0) })), 6, 'to nothing, with no closing');
    assert.equal(hoursChanged(steps(6, { patch: patch(4, 0, closes) })), 0);
    assert.equal(hoursChanged(steps(6, { patch: patch(4, 1, closes) })), 6, 'a closing leaves none');
    assert.equal(hoursChanged(steps(6, { patch: '@@ -1 +1 @@\n-  "title": "a"\n+  "title": "b"' })), 0);
    assert.equal(hoursChanged(steps(6, { patch: patch(2, 2) })), 0);
    assert.equal(hoursChanged(steps(6, { status: 'added', patch: '@@ -0,0 +1 @@\n+  "agentHours": 2' })), 0);
    assert.equal(hoursChanged(steps(6, { status: 'renamed', changes: 0 })), 0);
    assert.equal(hoursChanged(steps(6, {})), 6, 'a change GitHub does not show may be one');
    assert.equal(hoursChanged([{ filename: 'docs/work/records/F-001.md', patch: patch(4, 1) }]), 0);
  });
});
