// @ts-check
// B-507-T01: docs/periodic-procedures.md named a page of the Coordinator that does not exist, and nothing refused it.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { check, hereIn, listOf, pagesOf, readElsewhere } from '../tools/other-repository-paths.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const here = (/** @type {string} */ path) => path === 'docs/here.md';

test('every path of another repository that a page of NERV names is one that was found there', () => {
  const pages = pagesOf(root);
  assert.ok(pages.some(([path]) => path === 'docs/periodic-procedures.md'));
  assert.deepEqual(check(pages, listOf(root), hereIn(root)), []);
});

test('a path nobody found is refused, and so is a listed one that no page names', () => {
  const list = {
    found: { lantern: ['docs/oil.md', 'docs/wick.md'] },
    notBuilt: { 'docs/glass.md': 'approved, not built' },
  };
  const page =
    'Lantern (`docs/oil.md`), `docs/here.md`, `docs/glass.md`, `docs/work/records/B-001.md`, `docs/flame.md`';
  const wrong = check([['docs/decisions/light.md', page]], list, here);
  assert.equal(wrong.length, 2);
  assert.match(wrong[0], /light\.md names docs\/flame\.md, which is not in this repository/);
  assert.match(wrong[1], /has docs\/wick\.md, which no page names/);
});

test('--read finds what the other repository no longer has on its main branch', (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'nerv-other-paths-'));
  t.after(() => rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const at = join(folder, 'lantern');
  mkdirSync(join(at, 'docs'), { recursive: true });
  writeFileSync(join(at, 'docs/oil.md'), '# Oil\n');
  const git = (...args) =>
    execFileSync('git', ['-C', at, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args]);
  git('init', '-q');
  git('add', '.');
  git('commit', '-q', '-m', 'oil');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  const found = { lantern: ['docs/oil.md', 'docs/wick.md'], harbour: ['docs/pier.md'] };
  assert.deepEqual(readElsewhere({ found, notBuilt: {} }, folder), {
    gone: ['lantern has no docs/wick.md'],
    unread: ['harbour'],
  });
});
