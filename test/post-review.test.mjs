// @ts-check
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { MARKER, buildComment, parseComment } from '../tools/post-review.mjs';
import { partitionPrs } from '../src/queue-land.ts';

const head = 'a'.repeat(40);

test('the comment carries the marker, verdict, head, reviewer kind and findings', () => {
  const body = buildComment({ verdict: 'CHANGES', head, kind: 'security', findings: '- src/x.ts: unchecked input' });
  assert.ok(body.startsWith('Review verdict: CHANGES\n'));
  assert.ok(body.includes(MARKER));
  assert.deepEqual(parseComment(body), {
    verdict: 'CHANGES',
    head,
    kind: 'security',
    findings: '- src/x.ts: unchecked input',
  });
});

test('an approval without findings says so', () => {
  const body = buildComment({ verdict: 'APPROVE', head, kind: 'quick' });
  assert.equal(parseComment(body)?.findings, 'None.');
});

test('a missing or unknown verdict, kind or head is rejected', () => {
  assert.throws(() => buildComment({ head, kind: 'quick' }), /verdict/);
  assert.throws(() => buildComment({ verdict: 'MAYBE', head, kind: 'quick' }), /verdict/);
  assert.throws(() => buildComment({ verdict: 'APPROVE', kind: 'quick' }), /head/);
  assert.throws(() => buildComment({ verdict: 'APPROVE', head: 'not a hash', kind: 'quick' }), /head/);
  assert.throws(() => buildComment({ verdict: 'APPROVE', head: 'a'.repeat(39), kind: 'quick' }), /head/);
  assert.throws(() => buildComment({ verdict: 'APPROVE', head, kind: 'none' }), /kind/);
});

test('a comment without the verdict line or the marker is not a verdict', () => {
  assert.equal(parseComment('Looks good to me'), null);
  assert.equal(parseComment(buildComment({ verdict: 'APPROVE', head, kind: 'quick' }).replace(MARKER, '')), null);
});

// The join with the lander (src/queue-land.ts): a posted CHANGES names the PR and holds it back; a
// posted APPROVE is for people and lands nothing (B-472: every agent posts as the same GitHub user).
test('the lander reads the verdict the tool posts', () => {
  const pr = (number, body) => ({
    number,
    state: 'OPEN',
    isDraft: false,
    isCrossRepository: false,
    mergeable: 'MERGEABLE',
    mergeStateStatus: 'CLEAN',
    headRefOid: head,
    baseRefName: 'main',
    headRefName: `branch-${number}`,
    reviewDecision: '',
    statusCheckRollup: [{ name: 'check', status: 'COMPLETED', conclusion: 'SUCCESS' }],
    comments: [{ author: { login: 'nerv-bot' }, authorAssociation: 'NONE', body }],
  });
  const list = [
    pr(1, buildComment({ verdict: 'APPROVE', head, kind: 'design', findings: 'None.' })),
    pr(2, buildComment({ verdict: 'CHANGES', head, kind: 'quick', findings: '- fix it' })),
  ];
  assert.deepEqual(partitionPrs('alpha', list, 'nerv-bot'), {
    green: [],
    failing: [{ pr: 2, why: 'changes requested' }],
    unread: [{ pr: 1, why: 'its review was not read' }],
  });
});

test('the command line rejects a missing verdict and prints the comment with --dry-run', () => {
  const run = (...args) =>
    execFileSync('node', ['tools/post-review.mjs', ...args], { encoding: 'utf8', stdio: 'pipe' });
  assert.throws(() => run('12', '--head', head, '--kind', 'quick', '--dry-run'), /verdict/);
  const out = run('12', '--verdict', 'APPROVE', '--head', head, '--kind', 'design', '--dry-run');
  assert.equal(parseComment(out.trimEnd())?.kind, 'design');
});
