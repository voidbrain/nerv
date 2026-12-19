// @ts-check
// F-178-T18: NERV may pin @voidbrain/bricks to a Bricks next build for at most 3 days; the npm release is the reconcile step.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { checkBricksPin, nextBuildPinnedAt, parseBricksPin } from '../tools/check-bricks-pin.mjs';

const NEXT = 'https://github.com/voidbrain/bricks/releases/download/next-44335bb/voidbrain-bricks-0.36.0.tgz';
const DAY = 24 * 60 * 60 * 1000;
const dirs = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop(), { recursive: true, force: true });
});

const git = (cwd, args, env = {}) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...env } });
const commitPackage = (dir, spec, isoDate) => {
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ dependencies: { '@voidbrain/bricks': spec } }) + '\n');
  git(dir, ['add', 'package.json']);
  git(dir, ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', spec], {
    GIT_COMMITTER_DATE: isoDate,
    GIT_AUTHOR_DATE: isoDate,
  });
};

describe('F-178-T18 Bricks next-build pin', () => {
  it('reads a release range, a next build by commit, and anything else', () => {
    assert.deepEqual(parseBricksPin('^0.36.0'), { kind: 'release' });
    assert.deepEqual(parseBricksPin('0.36.0'), { kind: 'release' });
    assert.deepEqual(parseBricksPin(NEXT), { kind: 'next', sha: '44335bb' });
    assert.deepEqual(parseBricksPin('https://github.com/voidbrain/bricks/releases/download/next/x.tgz'), {
      kind: 'other',
    });
    assert.deepEqual(parseBricksPin('github:voidbrain/bricks#main'), { kind: 'other' });
    assert.deepEqual(parseBricksPin(undefined), { kind: 'other' });
  });

  it('passes on a release range whatever its age', () => {
    assert.equal(checkBricksPin({ spec: '^0.36.0', pinnedAt: undefined, now: Date.now() }).ok, true);
  });

  it('passes a next build pinned up to 3 days ago and fails after', () => {
    const now = Date.parse('2026-12-19T12:00:00Z');
    assert.equal(checkBricksPin({ spec: NEXT, pinnedAt: now - 3 * DAY + 1000, now }).ok, true);
    const late = checkBricksPin({ spec: NEXT, pinnedAt: now - 3 * DAY - 1000, now });
    assert.equal(late.ok, false);
    assert.match(late.message, /next-44335bb/);
    assert.match(late.message, /release/);
  });

  it('passes a next build not yet committed (no pin date) and fails a moving tag or other source', () => {
    const now = Date.now();
    assert.equal(checkBricksPin({ spec: NEXT, pinnedAt: undefined, now }).ok, true);
    assert.equal(checkBricksPin({ spec: 'github:voidbrain/bricks#main', pinnedAt: undefined, now }).ok, false);
  });

  it('reads the pin date from the commit that last switched package.json to that next build', () => {
    const dir = mkdtempSync(join(tmpdir(), 'nerv-bricks-pin-'));
    dirs.push(dir);
    git(dir, ['init', '-q']);
    commitPackage(dir, NEXT, '2026-12-01T10:00:00Z');
    commitPackage(dir, '^0.35.0', '2026-12-02T10:00:00Z');
    commitPackage(dir, NEXT, '2026-12-10T10:00:00Z');
    assert.equal(nextBuildPinnedAt(dir, NEXT), Date.parse('2026-12-10T10:00:00Z'));
    assert.equal(nextBuildPinnedAt(dir, 'https://example.invalid/other.tgz'), undefined);
  });
});
