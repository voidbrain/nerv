// F-204-T01: Health and doctor say when the Coordinator's checkout runs code older than its main. Only commits that touch
// src/, tools/ or the package files count as code; a commit that changes .solution.json counts as the project list;
// docs-only commits never count. Real git repositories in a temp folder, no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { checkCoordinatorLiveness } from '../src/coordinator-liveness.ts';
import { healthRows } from '../src/health-view.ts';

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.invalid',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.invalid',
    },
  }).trim();

function commit(repo: string, path: string, message: string) {
  const file = join(repo, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${message}\n`);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', message);
}

/** origin (bare), the Coordinator's checkout and an author clone that pushes to origin. */
function setup() {
  const root = mkdtempSync(join(tmpdir(), 'nerv-coord-live-'));
  const origin = join(root, 'origin.git'),
    author = join(root, 'author'),
    checkout = join(root, 'checkout');
  git(root, 'init', '-q', '--bare', '-b', 'main', origin);
  git(root, 'clone', '-q', origin, author);
  commit(author, 'src/cli.mjs', 'first');
  git(author, 'push', '-q', 'origin', 'main');
  git(root, 'clone', '-q', origin, checkout);
  return { root, author, checkout, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

test('F-204-T01: docs-only commits on main never count: the Coordinator reads live', async () => {
  const s = setup();
  try {
    commit(s.author, 'docs/notes.md', 'docs only');
    commit(s.author, 'docs/work/tasks/F-001-T01.json', 'a record');
    git(s.author, 'push', '-q', 'origin', 'main');
    const c = await checkCoordinatorLiveness(s.checkout, { fetch: true });
    assert.equal(c.codeCommits, 0);
    assert.equal(c.projectList, false);
    assert.equal(c.fetched, true);
    assert.equal(c.runningRevision, git(s.checkout, 'rev-parse', 'HEAD'));
    assert.equal(c.mainRevision, git(s.author, 'rev-parse', 'HEAD'));
    const row = healthRows({ coordinator: c }, null, 'en').find((r) => r.key === 'coordinator');
    assert.equal(row?.tone, 'ok');
    assert.match(row?.text ?? '', /^live · [0-9a-f]{7}$/);
  } finally {
    s.cleanup();
  }
});

test('F-204-T01: code commits and a project-list commit not live are counted and named, English and Italian', async () => {
  const s = setup();
  try {
    commit(s.author, 'src/index.mjs', 'code');
    commit(s.author, 'docs/a.md', 'docs');
    commit(s.author, 'tools/build.mjs', 'tool');
    commit(s.author, 'package.json', 'deps');
    commit(s.author, '.solution.json', 'add a project');
    git(s.author, 'push', '-q', 'origin', 'main');
    const c = await checkCoordinatorLiveness(s.checkout, { fetch: true });
    assert.equal(c.codeCommits, 3);
    assert.equal(c.projectList, true);
    const en = healthRows({ coordinator: c }, null, 'en').find((r) => r.key === 'coordinator');
    assert.equal(en?.tone, 'warn');
    assert.match(
      en?.text ?? '',
      /^3 code commits and the project list not live · running [0-9a-f]{7}, main [0-9a-f]{7}$/,
    );
    const it = healthRows({ coordinator: c }, null, 'it').find((r) => r.key === 'coordinator');
    assert.match(
      it?.text ?? '',
      /^3 commit di codice e l'elenco dei progetti non ancora attivi · in esecuzione [0-9a-f]{7}, main [0-9a-f]{7}$/,
    );
  } finally {
    s.cleanup();
  }
});

test('F-204-T01: only the project list changed reads as such', async () => {
  const s = setup();
  try {
    commit(s.author, '.solution.json', 'add a project');
    git(s.author, 'push', '-q', 'origin', 'main');
    const c = await checkCoordinatorLiveness(s.checkout, { fetch: true });
    const en = healthRows({ coordinator: c }, null, 'en').find((r) => r.key === 'coordinator');
    assert.match(en?.text ?? '', /^the project list not live · /);
    const it = healthRows({ coordinator: c }, null, 'it').find((r) => r.key === 'coordinator');
    assert.match(it?.text ?? '', /^l'elenco dei progetti non ancora attivo · /);
  } finally {
    s.cleanup();
  }
});

test('F-204-T01: without a fetch it compares against main as last fetched and says so', async () => {
  const s = setup();
  try {
    commit(s.author, 'src/index.mjs', 'code');
    git(s.author, 'push', '-q', 'origin', 'main');
    const c = await checkCoordinatorLiveness(s.checkout, { fetch: false });
    assert.equal(c.fetched, false);
    assert.equal(c.codeCommits, 0);
    const row = healthRows({ coordinator: c }, null, 'en').find((r) => r.key === 'coordinator');
    assert.match(row?.text ?? '', / · main as last fetched$/);
  } finally {
    s.cleanup();
  }
});

test('F-204-T01: a folder that is not a checkout reads unknown with its reason; no coordinator, no row', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nerv-coord-none-'));
  try {
    const c = await checkCoordinatorLiveness(root, { fetch: false });
    assert.equal(c.runningRevision, null);
    const row = healthRows({ coordinator: c }, null, 'en').find((r) => r.key === 'coordinator');
    assert.equal(row?.tone, 'warn');
    assert.match(row?.text ?? '', /^unknown · /);
    assert.equal(
      healthRows({}, null, 'en').some((r) => r.key === 'coordinator'),
      false,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
