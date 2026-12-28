import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';

const dir = new URL('../docs/decisions/', import.meta.url);

test('docs/decisions/README.md lists every decision page with its status', () => {
  const index = readFileSync(new URL('README.md', dir), 'utf8');
  const rows = index.split('\n').filter((line) => line.startsWith('|'));
  const missing: string[] = [];
  for (const page of readdirSync(dir)
    .filter((name) => name.endsWith('.md') && name !== 'README.md')
    .sort()) {
    const row = rows.find((line) => line.includes(`](${page})`));
    // A row is "| [Title](page.md) | status and scope | reconsider when |".
    if (!row || row.split('|').length < 5 || !row.split('|')[2].trim()) missing.push(page);
  }
  assert.deepEqual(missing, [], `decision pages missing from docs/decisions/README.md: ${missing.join(', ')}`);
});
