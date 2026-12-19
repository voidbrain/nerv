// @ts-check
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { MARKER, buildComment, parseComment } from '../tools/post-review.mjs';

const head = 'a'.repeat(40);

test('the comment carries the marker, verdict, head, reviewer kind and findings', () => {
  const body = buildComment({ verdict: 'CHANGES', head, kind: 'security', findings: '- src/x.ts: unchecked input' });
  assert.ok(body.startsWith(MARKER));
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
  assert.throws(() => buildComment({ verdict: 'APPROVE', head, kind: 'none' }), /kind/);
});

test('a comment without the marker is not a verdict', () => {
  assert.equal(parseComment('Looks good to me'), null);
});

test('the command line rejects a missing verdict and prints the comment with --dry-run', () => {
  const run = (...args) =>
    execFileSync('node', ['tools/post-review.mjs', ...args], { encoding: 'utf8', stdio: 'pipe' });
  assert.throws(() => run('12', '--head', head, '--kind', 'quick', '--dry-run'), /verdict/);
  const out = run('12', '--verdict', 'APPROVE', '--head', head, '--kind', 'design', '--dry-run');
  assert.equal(parseComment(out.trimEnd())?.kind, 'design');
});
