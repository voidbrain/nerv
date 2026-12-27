// F-174-T33: the compare window, pure parts: the versions to choose from, and what a comparison says in words.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { commitSide, compareFailure, firstSides, sideOptions, sumNotes, textNote } from '../src/compare-view.ts';
import { missingWords, plainName, shownTexts } from '../src/job-changes.ts';
import type { VersionComparison } from '../src/version-compare.ts';

const sides = {
  repo: 'nerv',
  defaultBranch: 'main',
  branches: ['f-900-t05', 'main', 'origin/main'],
  worktrees: [{ name: 'lane', branch: 'f-900-t05' }],
  hidden: 0,
};
const rome = { timeZone: 'Europe/Rome', now: new Date('2026-12-22T12:00:00.000Z') };
const side = (name: string, more = {}) => ({ side: name, commit: 'a'.repeat(40), uncommitted: false, ...more });
const comparison = (over: Partial<VersionComparison> = {}): VersionComparison => ({
  repo: 'nerv',
  from: side('main', { ref: 'origin/main', seenAt: '2026-12-22T08:05:00.000Z' }),
  to: side('worktree:lane'),
  way: 'since-split',
  common: 'b'.repeat(40),
  list: 'c'.repeat(64),
  files: [],
  total: 0,
  added: 0,
  removed: 0,
  unread: 0,
  limits: { files: 500, gitSeconds: 10, readSeconds: 10, textBytes: 256 * 1024 },
  ...over,
});

test('the versions to choose from: main with the day it arrived, the folder, worktrees, branches, a commit', () => {
  const options = sideOptions(sides, ['main', 'worktree:lane'], comparison(), 'en', rome);
  assert.deepEqual(
    options.map((o) => [o.value, o.label, o.group, o.hint]),
    [
      ['main', 'main (fetched 22 Dec 09:05)', undefined, undefined],
      ['checkout', "the project's own folder", undefined, undefined],
      ['commit', 'a commit…', undefined, undefined],
      ['worktree:lane', 'lane', 'Worktrees', 'f-900-t05'],
      ['branch:f-900-t05', 'f-900-t05', 'Branches', undefined],
      ['branch:main', 'main (this Mac)', 'Branches', undefined],
      ['branch:origin/main', 'origin/main', 'Branches', undefined],
    ],
  );
  const italian = sideOptions(sides, [], null, 'it', rome);
  assert.deepEqual(
    italian.slice(0, 4).map((o) => [o.label, o.group]),
    [
      ['main', undefined],
      ['la cartella del progetto', undefined],
      ['un commit…', undefined],
      ['lane', 'Cartelle di lavoro'],
    ],
  );
  const never = comparison({ from: side('main', { ref: 'main' }) });
  assert.equal(sideOptions(sides, [], never, 'en', rome)[0]!.label, 'main (never fetched)');
});

test('a side that is chosen stays in the list: a commit, and a branch that is gone', () => {
  const options = sideOptions(sides, ['commit:abc1234', 'branch:gone'], null, 'en', rome);
  assert.deepEqual(
    options.filter((o) => ['commit:abc1234', 'branch:gone'].includes(o.value)).map((o) => o.label),
    ['commit abc1234', 'gone'],
  );
  assert.equal(options.length, 9, 'each once');
});

test('it opens with a worktree against main, else with the project’s own folder', () => {
  assert.deepEqual(firstSides(sides), { from: 'main', to: 'worktree:lane' });
  assert.deepEqual(firstSides({ ...sides, worktrees: [] }), { from: 'main', to: 'checkout' });
});

test('a commit is asked for by its number, whole or its start', () => {
  assert.equal(commitSide(' ABC1234 '), 'commit:abc1234');
  assert.equal(commitSide('a'.repeat(40)), `commit:${'a'.repeat(40)}`);
  for (const words of ['', 'abc123', 'HEAD~1', '--output=x', 'a'.repeat(65)]) assert.equal(commitSide(words), null);
});

test('what a comparison leaves out is said with its number', () => {
  const seven = Array(7).fill({ path: 'x', state: 'added' });
  assert.deepEqual(sumNotes(comparison(), 'since-split', 'en'), []);
  assert.deepEqual(
    sumNotes(comparison({ total: 812, files: Array(500).fill({ path: 'x', state: 'added' }) }), 'since-split', 'en'),
    ['The first 500 of 812 files are listed.'],
  );
  assert.deepEqual(sumNotes(comparison({ unread: 7, total: 7, files: seven }), 'since-split', 'en'), [
    'Not read in the time or size NERV allows: 7 files. Their lines are not counted.',
  ]);
  assert.deepEqual(sumNotes(comparison({ unread: 1, total: 7, files: seven }), 'since-split', 'it'), [
    'Non letto nel tempo o nella dimensione che NERV concede: 1 file. Le sue righe non sono contate.',
  ]);
  assert.deepEqual(sumNotes(comparison({ way: 'everything', common: null }), 'since-split', 'en'), [
    'These two versions have no commit in common, so everything that differs is shown.',
  ]);
  assert.deepEqual(sumNotes(comparison({ way: 'everything' }), 'everything', 'en'), []);
  // A commit has no ignored files; a worktree can.
  const lane = side('worktree:lane', { uncommitted: true });
  assert.deepEqual(sumNotes(comparison({ to: lane }), 'since-split', 'en'), ['Ignored files are not shown.']);
  assert.deepEqual(sumNotes(comparison({ from: lane }), 'since-split', 'it'), ['I file ignorati non sono mostrati.']);
});

test('a comparison that failed says why in the page’s language', () => {
  assert.equal(
    compareFailure(404, 'en'),
    'One of these versions is no longer there. Choose another one, or read the versions again.',
  );
  assert.match(compareFailure(404, 'it'), /non c’è più/);
  assert.match(compareFailure(504, 'en'), /took too long/);
  assert.match(compareFailure(503, 'en'), /other versions/);
  assert.equal(compareFailure(500, 'en'), 'These versions cannot be compared now.');
  assert.equal(compareFailure(0, 'it'), 'Queste versioni non si possono confrontare ora.');
});

test('two texts that look the same say what differs', () => {
  const same = { before: 'a\n', after: 'a\n', hidden: false };
  assert.equal(
    textNote({ path: 'x', state: 'modified' }, { ...same, hidden: true }, 'en'),
    'These two texts look the same: they differ only in a hidden secret value.',
  );
  assert.equal(
    textNote({ path: 'x', state: 'modified', lineEndings: true }, { ...same, after: 'a\r\n' }, 'en'),
    'Only the line endings differ.',
  );
  assert.equal(
    textNote(
      { path: 'x', state: 'modified', lineEndings: true, added: 1, removed: 0 },
      { ...same, after: 'b\r\n' },
      'en',
    ),
    'The line endings differ too; that is not counted.',
  );
  assert.equal(textNote({ path: 'x', state: 'renamed', from: 'y' }, same, 'en'), 'The text is the same.');
  assert.equal(textNote({ path: 'x', state: 'modified' }, { ...same, after: 'b\n' }, 'en'), '');
  assert.match(
    textNote({ path: 'x', state: 'modified' }, { ...same, after: 'b\n', hidden: true }, 'en'),
    /hidden here/,
  );
});

test('a file without a text says why, also for what only a comparison finds', () => {
  assert.equal(
    missingWords({ missing: 'filter' }, 'en'),
    'Kept with Git LFS or another filter: its contents are not compared.',
  );
  assert.equal(
    missingWords({ missing: 'unread' }, 'en'),
    'Not read: over the time or size NERV allows for a worktree.',
  );
  assert.equal(missingWords({ missing: 'repository' }, 'en'), 'Another repository inside this one: it is not opened.');
  assert.match(missingWords({ missing: 'assumed' }, 'en'), /told not to look at it/);
  assert.equal(missingWords({ missing: 'unreadable' }, 'en'), 'NERV could not read this file.');
  assert.equal(missingWords({ missing: 'unreadable' }, 'it'), 'NERV non è riuscito a leggere questo file.');
});

test('one file’s answer is its two texts, or the reason there is none', () => {
  assert.deepEqual(shownTexts({ before: { missing: 'absent' }, after: { text: 'a', hidden: true } }, 'en'), {
    before: '',
    after: 'a',
    hidden: true,
  });
  assert.equal(
    shownTexts({ before: { text: 'a', hidden: false }, after: { missing: 'binary', size: 90 } }, 'en'),
    'A binary file (90 B): there is no text to compare.',
  );
});

test('a sign in a name that is not seen, or turns the text round, is written out', () => {
  assert.equal(plainName('invoice\u202etxt.exe'), 'invoice[U+202E]txt.exe');
  assert.equal(plainName('a\nb\u200f\u2066'), 'a[U+000A]b[U+200F][U+2066]');
  assert.equal(plainName('src/perché naïve.ts'), 'src/perché naïve.ts');
});
