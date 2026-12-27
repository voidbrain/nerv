/**
 * B-436-T12: the web build type-checks every file that the page's imports reach, type-only ones too, with the page's
 * own library setting. One import from a shared file to the service's core makes that build fail, and only that build.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');

test("the page's imports never reach the service's core", () => {
  const from = new Map<string, string | null>([[join(ROOT, 'web/src/main.ts'), null]]);
  for (const file of from.keys())
    for (const [, path] of readFileSync(file, 'utf8').matchAll(/(?:from\s+|import\(\s*|import\s+)'(\.[^']+)'/g)) {
      const to = resolve(dirname(file), path!);
      if (to.endsWith('.ts') && existsSync(to) && !from.has(to)) from.set(to, file);
    }
  assert.ok(from.size > 200, 'the page was read');
  for (const core of ['executors', 'store', 'runtime', 'nervous-process']) {
    const chain: string[] = [];
    for (let at: string | null | undefined = join(ROOT, `src/${core}.ts`); at && from.has(at); at = from.get(at))
      chain.push(relative(ROOT, at));
    assert.equal(chain.join(' <- '), '');
  }
});
