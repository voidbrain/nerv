// @ts-check
// F-178-T18: NERV may pin @voidbrain/bricks to a Bricks next build for at most 3 days; the npm release is the reconcile step.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, it } from 'node:test';
import { checkBricksPin, headHoldsPin, nextBuildPinnedAt, parseBricksPin } from '../tools/check-bricks-pin.mjs';

const NEXT = 'https://github.com/voidbrain/bricks/releases/download/next-44335bb/voidbrain-bricks-0.36.0.tgz';
const DAY = 24 * 60 * 60 * 1000;
const dirs = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop(), { recursive: true, force: true });
});

const git = (cwd, args, env = {}) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...env } });
const commitPackage = (dir, spec, isoDate, committerDate = isoDate) => {
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ dependencies: { '@voidbrain/bricks': spec } }) + '\n');
  git(dir, ['add', 'package.json']);
  git(dir, ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', spec], {
    GIT_COMMITTER_DATE: committerDate,
    GIT_AUTHOR_DATE: isoDate,
  });
};

/** A module for --import that answers every fetch with `answer`, so no test asks GitHub. */
const network = (answer) => `data:text/javascript,${encodeURIComponent(`globalThis.fetch = () => ${answer};`)}`;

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

  it('dates the pin by its author date, so a rebase or amend does not reset the 3 days', () => {
    const dir = mkdtempSync(join(tmpdir(), 'nerv-bricks-pin-'));
    dirs.push(dir);
    git(dir, ['init', '-q']);
    commitPackage(dir, NEXT, '2026-12-01T10:00:00Z', '2026-12-10T10:00:00Z');
    assert.equal(nextBuildPinnedAt(dir, NEXT), Date.parse('2026-12-01T10:00:00Z'));
  });

  it('fails an undated next build when HEAD already holds it, or in CI', () => {
    const now = Date.now();
    const undated = { spec: NEXT, pinnedAt: undefined, now };
    assert.equal(checkBricksPin({ ...undated, headHasPin: true }).ok, false);
    assert.equal(checkBricksPin({ ...undated, ci: true }).ok, false);
    assert.equal(checkBricksPin({ ...undated, headHasPin: false, ci: false }).ok, true);
  });

  it('knows whether HEAD holds the pin: committed yes, working tree only or no Git no', () => {
    const dir = mkdtempSync(join(tmpdir(), 'nerv-bricks-pin-'));
    dirs.push(dir);
    assert.equal(headHoldsPin(dir, NEXT), false);
    git(dir, ['init', '-q']);
    commitPackage(dir, '^0.36.0', '2026-12-01T10:00:00Z');
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ dependencies: { '@voidbrain/bricks': NEXT } }) + '\n');
    assert.equal(headHoldsPin(dir, NEXT), false);
    commitPackage(dir, NEXT, '2026-12-02T10:00:00Z');
    assert.equal(headHoldsPin(dir, NEXT), true);
  });

  it('the command fails in CI on a copy without Git and passes locally until the pin is committed', () => {
    const dir = mkdtempSync(join(tmpdir(), 'nerv-bricks-pin-'));
    dirs.push(dir);
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ dependencies: { '@voidbrain/bricks': NEXT } }) + '\n');
    const tool = fileURLToPath(new URL('../tools/check-bricks-pin.mjs', import.meta.url));
    const run = (env) =>
      spawnSync(process.execPath, ['--import', network("Promise.reject(Error('offline'))"), tool], {
        cwd: dir,
        encoding: 'utf8',
        env,
      });
    const { CI: _ci, GITHUB_ACTIONS: _gha, ...local } = process.env;
    assert.equal(run({ ...local, GIT_CEILING_DIRECTORIES: tmpdir() }).status, 0);
    assert.equal(run({ ...local, GIT_CEILING_DIRECTORIES: tmpdir(), CI: 'true' }).status, 1);
  });
});

describe('B-571 the pinned next build still exists', () => {
  const check = (spec, answer) => {
    const dir = mkdtempSync(join(tmpdir(), 'nerv-bricks-pin-'));
    dirs.push(dir);
    git(dir, ['init', '-q']);
    commitPackage(dir, spec, new Date().toISOString());
    const tool = fileURLToPath(new URL('../tools/check-bricks-pin.mjs', import.meta.url));
    const r = spawnSync(process.execPath, ['--import', network(answer), tool], { cwd: dir, encoding: 'utf8' });
    return { status: r.status, out: r.stdout + r.stderr };
  };

  it('fails when GitHub says the file is gone, and names the build', () => {
    for (const status of [404, 410]) {
      const gone = check(NEXT, `Promise.resolve(new Response(null, { status: ${status} }))`);
      assert.equal(gone.status, 1, gone.out);
      assert.match(gone.out, /next-44335bb.*no longer exists/);
    }
  });

  it('passes when the file is there, and says so when it could not look', () => {
    const there = check(NEXT, 'Promise.resolve(new Response(null, { status: 200 }))');
    assert.equal(there.status, 0, there.out);
    assert.doesNotMatch(there.out, /could not/);
    for (const answer of ["Promise.reject(Error('offline'))", 'Promise.resolve(new Response(null, { status: 503 }))']) {
      const unknown = check(NEXT, answer);
      assert.equal(unknown.status, 0, unknown.out);
      assert.match(unknown.out, /could not ask GitHub/);
    }
  });

  it('asks nothing for a release range', () => {
    const release = check('^0.40.0', "(console.log('asked'), Promise.resolve(new Response(null, { status: 404 })))");
    assert.equal(release.status, 0, release.out);
    assert.doesNotMatch(release.out, /asked/);
  });
});
