// @ts-check
// F-245-T04: a page takes its parts and its look from 🧱 Bricks. Any part, not those of a list: the header was copied into
// Home and Print because every check knew only what it had been told about.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { compare, components, copies, own, read } from '../tools/ui-own.mjs';

const part = (/** @type {string} */ html, css = '') => `@Component({ template: \`${html}\`, styles: \`${css}\` })`;
const none = { files: {}, copies: {} };

test('a first footer, panel, table or button of a new page is refused; Bricks parts and text are not', () => {
  for (const html of [
    '<footer>v1</footer>',
    '<aside>notes</aside>',
    '<table></table>',
    '<button type="button">Go</button>',
    '<header></header>',
  ])
    assert.match(
      compare(read(new Map([['new-page.ts', part(html)]])), none).over.join(),
      /new-page\.ts: 1 hand-built parts, 0 allowed/,
      html,
    );
  assert.deepEqual(
    own(part('<!-- <footer> --><bx-card><p>One <b>two</b></p></bx-card><nerv-page-header at="home" />')),
    { parts: 0, looks: 0 },
  );
});

test('a look of its own is refused; arranging is not', () => {
  assert.equal(own(part('', '.a { background: var(--panel); border: 1px solid red; border-radius: 8px }')).looks, 3);
  assert.equal(
    own(part('', ':host { display: grid; gap: 8px; margin: 0; border: 0; background: none } /* border: 1px */')).looks,
    0,
  );
});

test('a piece in two components is refused, whatever the order of its lines', () => {
  const found = copies(
    new Map([
      [
        'one.ts',
        part('<div class="x"><p><b><i><span></span></i></b></p></div>', '.a { margin: 0; gap: 4px; color: red }'),
      ],
      [
        'two.ts',
        part('<div class="x"><p><b><i><span></span></i></b></p></div>', '.b { color: red; margin: 0; gap: 4px }'),
      ],
    ]),
  );
  assert.deepEqual(
    [...found].map(([s, names]) => [s.split(' ')[0], names]),
    [
      ['style', ['one.ts', 'two.ts']],
      ['layout', ['one.ts', 'two.ts']],
    ],
  );
});

test('NERV builds nothing by hand beyond what tools/ui-own.json counts, and the counts only go down', () => {
  const { over, under } = compare(read(components()), JSON.parse(readFileSync('tools/ui-own.json', 'utf8')));
  assert.deepEqual(over, [], 'take it from Bricks, or add it to Bricks first');
  assert.deepEqual(under, [], 'fewer than counted: run node tools/ui-own.mjs --write, so that they cannot come back');
});

test('the build and the quick check refuse it too, not only the tests', () => {
  const { scripts } = JSON.parse(readFileSync('package.json', 'utf8'));
  assert.match(scripts.build, /^node tools\/ui-own\.mjs --new && /);
  assert.match(scripts['check:fast'], /npm run check:ui-own\b/);
  assert.equal(scripts['check:ui-own'], 'node tools/ui-own.mjs');
});

test('a global rule for a plain element counts too: it bends every Bricks part with one inside', () => {
  assert.deepEqual(own('/*global*/styles: `nav{margin-top:65px}header,p{gap:1px}.x nav{gap:1px}body{margin:0}`'), {
    parts: 3,
    looks: 0,
  });
  assert.equal(own('styles: `nav{margin-top:65px}`').parts, 0, 'inside a component it stays there');
});
