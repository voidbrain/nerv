import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { it } from 'node:test';

const ROOT = join(import.meta.dirname, '..');

// B-559: at each start the installed Chrome on a Mac copies itself into the temporary folder, about 1,350 files, and
// removes the copy only when it closes by itself. A test ends it with a signal, so each run left one copy.
it('B-559: whatever starts the installed Chrome tells it not to copy itself', () => {
  const starts = ['test', 'tools']
    .flatMap((folder) =>
      readdirSync(join(ROOT, folder), { recursive: true, encoding: 'utf8' }).map((name) => join(folder, name)),
    )
    .filter((file) => /\.(?:mjs|js|ts)$/.test(file) && file !== join('test', 'chrome-copies.test.ts'))
    .map((file) => ({ file, text: readFileSync(join(ROOT, file), 'utf8') }))
    .filter(({ text }) => text.includes('Google Chrome.app/Contents'));
  assert.ok(starts.length >= 5, 'the files that start Chrome are found');
  assert.deepEqual(
    starts.filter(({ text }) => !text.includes("'--disable-features=MacAppCodeSignClone'")).map(({ file }) => file),
    [],
  );
});
