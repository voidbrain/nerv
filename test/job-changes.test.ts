import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  commitWords,
  fileTree,
  fileViews,
  missingWords,
  shownTexts,
  sizeWords,
  viewHeight,
  viewOf,
} from '../src/job-changes.ts';

test('a file offers the views it can have: no Side by side in a narrow panel, no Original of a new file', () => {
  assert.deepEqual(fileViews('modified', true), ['side', 'inline', 'original', 'modified']);
  assert.deepEqual(fileViews('renamed', false), ['inline', 'original', 'modified']);
  assert.deepEqual(fileViews('added', true), ['side', 'inline', 'modified']);
  assert.deepEqual(fileViews('deleted', false), ['inline', 'original']);
});

test('the chosen view holds for every file that has it, else the diff is shown', () => {
  assert.equal(viewOf('original', ['side', 'inline', 'original', 'modified']), 'original');
  assert.equal(viewOf('original', ['side', 'inline', 'modified']), 'side');
  assert.equal(viewOf('side', ['inline', 'original', 'modified']), 'inline');
  assert.equal(viewOf(null, ['side', 'inline', 'original', 'modified']), 'side');
  assert.equal(viewOf('something else', ['inline', 'original']), 'inline');
});

test('a file that is not shown says why, with its size', () => {
  assert.equal(
    missingWords({ missing: 'binary', size: 14_336 }, 'en'),
    'A binary file (14 KB): there is no text to compare.',
  );
  assert.equal(
    missingWords({ missing: 'large', size: 1_258_291 }, 'en'),
    'Too large to show here (1.2 MB, over 256 KB).',
  );
  assert.equal(
    missingWords({ missing: 'large', size: 1_258_291 }, 'it'),
    'Troppo grande da mostrare qui (1,2 MB, oltre 256 KB).',
  );
  assert.equal(
    missingWords({ missing: 'link' }, 'en'),
    'A link to another file or project: there is no text to compare.',
  );
  assert.equal(
    missingWords({ missing: 'binary', size: 90 }, 'it'),
    'Un file binario (90 B): non c’è testo da confrontare.',
  );
});

test('the list gives the size of a file it cannot show, before and after when it changed', () => {
  assert.equal(sizeWords({ before: 14_336, after: 16_384 }, 'en'), '14 KB → 16 KB');
  assert.equal(sizeWords({ before: 1_258_291, after: 1_258_300 }, 'it'), '1,2 MB');
  assert.equal(sizeWords({ after: 90 }, 'en'), '90 B');
});

test('the files of the folder as a tree: folders first, each once, by name', () => {
  assert.deepEqual(fileTree(['b.ts', 'src/z.ts', 'src/a/x.ts', 'a.md']), [
    {
      path: 'src',
      name: 'src',
      kind: 'folder',
      children: [
        {
          path: 'src/a',
          name: 'a',
          kind: 'folder',
          children: [{ path: 'src/a/x.ts', name: 'x.ts', kind: 'file' }],
        },
        { path: 'src/z.ts', name: 'z.ts', kind: 'file' },
      ],
    },
    { path: 'a.md', name: 'a.md', kind: 'file' },
    { path: 'b.ts', name: 'b.ts', kind: 'file' },
  ]);
});

test('a short file takes its own height, a long one scrolls', () => {
  assert.equal(viewHeight(['one\n', 'one\ntwo\n'], 'side'), viewHeight(['one\ntwo\n'], 'modified'));
  // One column: the new text's lines and the removed ones, nothing empty under them.
  assert.equal(
    viewHeight(['a\n'.repeat(9), 'b\n'.repeat(12)], 'inline', 3),
    viewHeight(['b\n'.repeat(15)], 'modified'),
  );
  assert.equal(viewHeight(['a\n'.repeat(5000)], 'modified'), viewHeight(['a\n'.repeat(9000)], 'modified'));
});

test('B-573: a submodule lists its commits before and after, and says so in English and Italian without a diff', () => {
  const first = '1'.repeat(40);
  const second = '2'.repeat(40);
  const sub = (commit: string) => ({ missing: 'submodule' as const, commit });
  const absent = { missing: 'absent' as const };
  assert.equal(commitWords({ before: first, after: second }), '1111111 → 2222222');
  assert.equal(commitWords({ after: second }), '2222222');
  assert.equal(commitWords({ before: first }), '1111111');
  assert.equal(commitWords({ before: first, after: first }), '1111111');
  assert.equal(commitWords(undefined), '');

  assert.equal(
    shownTexts({ before: sub(first), after: sub(second) }, 'en'),
    `A submodule (commit ${first} → ${second}): its contents are not compared.`,
  );
  assert.equal(
    shownTexts({ before: sub(first), after: sub(second) }, 'it'),
    `Un sottomodulo (commit ${first} → ${second}): il contenuto non è confrontato.`,
  );
  assert.equal(
    shownTexts({ before: absent, after: sub(second) }, 'en'),
    `A submodule (added at commit ${second}): its contents are not compared.`,
  );
  assert.equal(
    shownTexts({ before: absent, after: sub(second) }, 'it'),
    `Un sottomodulo (aggiunto al commit ${second}): il contenuto non è confrontato.`,
  );
  assert.equal(
    shownTexts({ before: sub(first), after: absent }, 'en'),
    `A submodule (removed, was commit ${first}): its contents are not compared.`,
  );
  assert.equal(
    shownTexts({ before: sub(first), after: absent }, 'it'),
    `Un sottomodulo (rimosso, prima al commit ${first}): il contenuto non è confrontato.`,
  );
  assert.equal(
    shownTexts({ before: sub(first), after: sub(first) }, 'en'),
    `A submodule (commit ${first}): its contents are not compared.`,
  );
  assert.equal(missingWords({ missing: 'submodule' }, 'en'), 'A submodule: its contents are not compared.');
  assert.equal(missingWords({ missing: 'submodule' }, 'it'), 'Un sottomodulo: il contenuto non è confrontato.');
});
