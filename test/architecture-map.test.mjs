// @ts-check
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { checkRuntime, runtimeSection, writeRuntime } from '../tools/architecture-map.mjs';

const REPO_ROOT = resolve(import.meta.dirname, '..');

/** An invented tree: one process, one route module, one runner. */
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'nerv-architecture-map-'));
  mkdirSync(join(dir, 'src'), { recursive: true });
  mkdirSync(join(dir, 'docs/architecture'), { recursive: true });
  writeFileSync(
    join(dir, 'src/brain-process.ts'),
    '// Execution boundary: model routes only.\nexport const x = 1;\n',
  );
  writeFileSync(
    join(dir, 'src/server.ts'),
    "if (req.method === 'GET' && path === '/api/status') {}\n",
  );
  writeFileSync(
    join(dir, 'src/eva-runner.ts'),
    "/** Runs a job. */\nconst sandboxBin = '/usr/bin/sandbox-exec';\nconst p = process.env.HOME;\n",
  );
  writeFileSync(
    join(dir, 'docs/architecture/runtime.md'),
    '# Architecture\n\nHand-written prose.\n\n<!-- runtime-map:start -->\n<!-- runtime-map:end -->\n',
  );
  return dir;
}

test('the generated section lists a route found in src/server.ts', () => {
  const dir = fixture();
  try {
    assert.match(runtimeSection(dir), /`\/api\/status`/);
    assert.match(runtimeSection(dir), /Execution boundary: model routes only/);
    assert.match(runtimeSection(dir), /sandbox-exec/);
    assert.match(runtimeSection(dir), /`HOME`/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the check fails while the committed section is stale, and passes after a write', () => {
  const dir = fixture();
  try {
    assert.equal(checkRuntime({ rootDir: dir }).ok, false);
    writeRuntime({ rootDir: dir });
    assert.equal(checkRuntime({ rootDir: dir }).ok, true);
    writeFileSync(
      join(dir, 'src/server.ts'),
      "if (path === '/api/status') {}\nif (path === '/api/added') {}\n",
    );
    const stale = checkRuntime({ rootDir: dir });
    assert.equal(stale.ok, false);
    assert.match(stale.errors.join('\n'), /node tools\/architecture-map\.mjs/);
    writeRuntime({ rootDir: dir });
    assert.match(readFileSync(join(dir, 'docs/architecture/runtime.md'), 'utf8'), /\/api\/added/);
    assert.match(readFileSync(join(dir, 'docs/architecture/runtime.md'), 'utf8'), /Hand-written prose\./);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the committed docs/architecture/runtime.md is fresh', () => {
  const result = checkRuntime({ rootDir: REPO_ROOT });
  assert.equal(result.ok, true, result.errors.join('\n'));
});
