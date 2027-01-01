// @ts-check
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { findPrReferences, implementedWithoutPr, prFromEvent, pullProblems } from '../tools/check-pr-record.mjs';

const tool = fileURLToPath(new URL('../tools/check-pr-record.mjs', import.meta.url));
const dirs = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop(), { recursive: true, force: true });
});
/** A neutral repository with one record, one task and a reconciliation log. */
function repo({ record = '', task = {}, log = '' } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'nerv-pr-record-'));
  dirs.push(root);
  for (const dir of ['docs/work/records', 'docs/work/tasks', 'docs/archive'])
    mkdirSync(join(root, dir), { recursive: true });
  writeFileSync(join(root, 'docs/work/records/F-001.md'), `### F-001\n\n${record}\n`);
  writeFileSync(join(root, 'docs/work/tasks/F-001-T01.json'), JSON.stringify({ id: 'F-001-T01', ...task }));
  writeFileSync(join(root, 'docs/archive/reconciliation-2030.md'), `# Log\n\n${log}\n`);
  return root;
}
const run = (root, event) => {
  const path = join(root, 'event.json');
  writeFileSync(path, JSON.stringify(event));
  return spawnSync(process.execPath, [tool], {
    cwd: root,
    env: { ...process.env, GITHUB_EVENT_PATH: path },
    encoding: 'utf8',
  });
};
const pull = (number, user = { login: 'owner', type: 'User' }) => ({ pull_request: { number, user } });

describe('F-105: a pull request names itself in the backlog', () => {
  it('finds the PR in a record link, a task prs entry or the reconciliation log, and not as a longer number', () => {
    assert.deepEqual(findPrReferences(repo({ record: '[PR #12](https://example.invalid/pull/12)' }), 12), [
      'docs/work/records/F-001.md',
    ]);
    assert.deepEqual(findPrReferences(repo({ task: { prs: [{ pr: 12, note: 'fix' }] } }), 12), [
      'docs/work/tasks/F-001-T01.json',
    ]);
    // Harness 14.14.0 (F-155-T03): the lander writes a landing, and its train, into the step's history.
    for (const entry of [{ pr: 12 }, { pr: 11, train: 12 }])
      assert.deepEqual(findPrReferences(repo({ task: { history: [entry] } }), 12), ['docs/work/tasks/F-001-T01.json']);
    assert.deepEqual(findPrReferences(repo({ log: 'Reconciled in PR #12.' }), 12), [
      'docs/archive/reconciliation-2030.md',
    ]);
    assert.deepEqual(findPrReferences(repo({ record: 'PR #123 and /pull/120' }), 12), []);
    assert.throws(() => findPrReferences(repo(), 0), /Invalid PR number/);
  });

  it('F-190-T01: finds the PR in a JSON-and-prose record: its prose Notes or its JSON verification evidence', () => {
    const root = repo({ record: '| **Issue** | Markdown record, PR #11 |' });
    writeFileSync(join(root, 'docs/work/records/F-002.md'), '# F-002\n\n## Notes\n\n2030-01-02: merged in #12.\n');
    writeFileSync(
      join(root, 'docs/work/records/F-002.json'),
      JSON.stringify({ version: 1, id: 'F-002', verification: { evidence: 'CI of #13' } }),
    );
    assert.deepEqual(findPrReferences(root, 11), ['docs/work/records/F-001.md']);
    assert.deepEqual(findPrReferences(root, 12), ['docs/work/records/F-002.md']);
    assert.deepEqual(findPrReferences(root, 13), ['docs/work/records/F-002.json']);
  });

  it('Harness 14.6.0 (B-189): finds the PR in a note fragment under docs/work/notes/<ID>/, and not in a misnamed folder', () => {
    const root = repo({ record: 'no PR here' });
    mkdirSync(join(root, 'docs/work/notes/F-001'), { recursive: true });
    writeFileSync(join(root, 'docs/work/notes/F-001/2030-01-02-1200-merged.md'), 'Merged in #12.\n');
    mkdirSync(join(root, 'docs/work/notes/misc'), { recursive: true });
    writeFileSync(join(root, 'docs/work/notes/misc/2030-01-02-1200-other.md'), 'Merged in #13.\n');
    assert.deepEqual(findPrReferences(root, 12), ['docs/work/notes/F-001/2030-01-02-1200-merged.md']);
    assert.deepEqual(findPrReferences(root, 13), []);
  });

  it('F-190-T01 review: a malformed JSON record is read as text, never parsed, so it cannot crash the check', () => {
    // None of NERV's own readers parses a record's JSON: this check and check-threat-map read it as text or by its
    // name; the harness's work-items check refuses a malformed one.
    const root = repo({ record: '| **Issue** | Markdown record |' });
    writeFileSync(join(root, 'docs/work/records/F-002.json'), '{ "version": 1, "evidence": "CI of #14",');
    assert.deepEqual(findPrReferences(root, 14), ['docs/work/records/F-002.json']);
    assert.deepEqual(findPrReferences(root, 15), []);
  });

  it('passes a PR its branch names, fails one it does not with the places to edit, and skips pushes and bots', () => {
    const named = run(repo({ record: '[PR #7](https://example.invalid/pull/7)' }), pull(7));
    assert.equal(named.status, 0, named.stderr);
    assert.match(named.stdout, /PR #7 is named in docs\/work\/records\/F-001\.md/);
    const missing = run(repo({ record: 'opened in this PR' }), pull(7));
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /PR #7 is named in no record/);
    assert.match(
      missing.stderr,
      // Harness 14.6.0 (B-189): a record's note fragments are a place too, so the list names them. 14.14.0: a step's history too.
      /docs\/work\/records\/\*\.md; docs\/work\/notes\/<ID>\/\*\.md; docs\/work\/tasks\/\*\.json \(prs, history\); docs\/archive\/reconciliation/,
    );
    const push = run(repo(), { ref: 'refs/heads/main' });
    assert.equal(push.status, 0);
    assert.match(push.stdout, /skipped: not a pull request run/);
    assert.deepEqual(prFromEvent(pull(9, { login: 'dependabot[bot]', type: 'Bot' })), {
      skip: 'opened by dependabot[bot]',
    });
    assert.equal(run(repo(), pull(9, { login: 'dependabot[bot]', type: 'Bot' })).status, 0);
  });

  it('B-370: an implemented step that names no PR fails the check on every run, the push and the PR alike', () => {
    const bare = repo({ task: { status: 'implemented', prs: [] } });
    assert.deepEqual(implementedWithoutPr(bare), ['F-001-T01']);
    assert.deepEqual(implementedWithoutPr(repo({ task: { status: 'implemented' } })), ['F-001-T01']);
    assert.deepEqual(implementedWithoutPr(repo({ task: { status: 'implemented', prs: [{ pr: 3 }] } })), []);
    assert.deepEqual(implementedWithoutPr(repo({ task: { status: 'planned', prs: [] } })), []);
    for (const event of [{ ref: 'refs/heads/main' }, pull(7)]) {
      const res = run(bare, event);
      assert.equal(res.status, 1);
      assert.match(res.stderr, /F-001-T01: implemented but names no PR in "prs"/);
    }
  });

  it("Harness 18.1.0: the harness's questions are in NERV's own copy too: the target, a rule change, a review", () => {
    const ask = (/** @type {object} */ more, said = '') =>
      pullProblems({
        pull: { base: { ref: 'main' }, head: { ref: 'fix/one' }, body: '' },
        stamp: { behaviour: { runner: 'run' }, forked: { 'tools/check-pr-record.mjs': {} } },
        changed: [],
        said: `${said}\nNo repair: an invented change`, // the question of 18.6.0 has its own test below
        reconciles: false,
        finishesB: false,
        known: '',
        ...more,
      }).join('\n');
    const page = { changed: [{ path: 'AGENTS.md', lines: 1 }] };
    const fork = { changed: [{ path: 'tools/check-pr-record.mjs', lines: 11 }] };
    assert.equal(ask({}), '');
    assert.match(ask({ pull: { base: { ref: 'other' } } }), /goes to other, not main/);
    assert.match(ask(page), /say "Kind of change: rule change"/);
    assert.match(ask(page, 'Kind of change: rule change'), /names its run/);
    assert.equal(ask(page, 'Kind of change: wording fix'), '');
    assert.match(ask(fork), /name the review by somebody who did not write it/);
    assert.match(ask(fork, 'Review: not ready yet'), /name the review/);
    assert.equal(ask(fork, 'Review: read by another agent, no finding'), '');
    assert.equal(ask({ ...page, reconciles: true }), '');
  });

  it("Harness 18.6.0: NERV's own copy asks what a pull request repairs, and refuses a half-taken copy", () => {
    const ask = (/** @type {object} */ more, said = '') =>
      pullProblems({
        pull: { base: { ref: 'main' }, head: { ref: 'fix/one' }, body: '' },
        stamp: {},
        changed: [{ path: 'src/one.ts', lines: 1 }],
        said,
        reconciles: false,
        finishesB: false,
        known: '',
        ...more,
      }).join('\n');
    assert.match(ask({}), /answers the eight lines/);
    assert.equal(ask({}, 'No repair: a new page'), '');
    assert.match(ask({ finishesB: true }, 'No repair: a new page'), /finishes a B- step, which is a repair/);
    assert.equal(ask({ changed: [{ path: 'docs/work/tasks/F-001-T01.json', lines: 1 }] }), '');
    assert.match(ask({ finishesB: undefined }), /not worked out here: finishesB/);
  });

  it("B-370: this repository's implemented steps each name a PR", () => {
    assert.deepEqual(implementedWithoutPr(process.cwd()), []);
  });
});
