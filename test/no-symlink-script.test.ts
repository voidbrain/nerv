// B-166-T01: no npm script links node_modules to another checkout: every worktree runs npm ci (B-098 refuses npm ci
// through a symlinked node_modules).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('B-166-T01: no npm script creates a node_modules symlink', () => {
  const { scripts } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
    scripts: Record<string, string>;
  };
  const linking = Object.entries(scripts).filter(([, command]) =>
    /\bln\b[^&|;]*node_modules|symlink[^&|;]*node_modules/.test(command),
  );
  assert.deepEqual(linking, []);
});
