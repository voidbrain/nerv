// F-245-T08: a new page cannot be made without NERV's one header, nor draw a header of its own beside it. The pages are
// read from the app's routes, so nobody keeps a list. test/one-header.browser.mjs looks at the header itself.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

const WEB = join(import.meta.dirname, '../web/src');
const read = (file: string): string => readFileSync(join(WEB, file), 'utf8');

/** Not pages of their own: why each has no header. */
const WITHOUT: Record<string, string> = {
  'own-window-page.ts': 'one Coding window alone in a browser window: it has that window’s title bar',
  'app-opening.ts': 'only the word shown while another app opens',
};
/** Files that may write a <header> element: the part itself, and the title bars and columns that are no page header. */
const HEADERS: Record<string, string> = {
  'dashboard/page-header.ts': 'the header itself, with the old page’s under Eva',
  'own-window-page.ts': 'the title bar of a Coding window alone',
  'compare-view.ts': 'the head of a compared answer',
  'compare-panel.ts': 'the head of a compared answer',
};

test('every page of the app has the one header, exactly once', () => {
  const pages = new Set(
    [...read('app.ts').matchAll(/loadComponent:\s*\(\)\s*=>\s*import\('\.\/([^']+)'\)/g)].map((m) => m[1]!),
  );
  assert.ok(pages.size >= 5, 'the routes are read from app.ts');
  assert.doesNotMatch(read('app.ts'), /\bcomponent:/, 'a page is loaded by loadComponent, which this test reads');
  for (const file of pages)
    assert.equal(
      read(file).split('<nerv-page-header').length - 1,
      WITHOUT[file] ? 0 : 1,
      `${file}: use <nerv-page-header at="…" /> (web/src/dashboard/page-header.ts), not a header of its own`,
    );
  for (const file of Object.keys(WITHOUT))
    assert.ok(pages.has(file), `${file} is no page any more: drop it from WITHOUT`);
});

test('no other file writes a header or takes Bricks’ page header by itself', () => {
  const files = readdirSync(WEB, { recursive: true, encoding: 'utf8' })
    .map((file) => file.replaceAll('\\', '/'))
    .filter((file) => file.endsWith('.ts'));
  const found = files.filter((file) => /<header\b|<bx-app-header\b/.test(read(file)));
  assert.deepEqual(found.sort(), Object.keys(HEADERS).sort());
});
