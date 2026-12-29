/** F-174-T39: which version the lines selected in the editor, the Changes tab and the compare window are from. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ofComparison, ofFile, ofJob } from '../src/code-selected.ts';
import { selectionText } from '../src/terminal-selection.ts';

const [A, B, C] = ['a', 'b', 'c'].map((x) => x.repeat(40)) as [string, string, string];
const lines = { firstLine: 2, lastLine: 3, text: 'two\nthree' };
const head = (code: Parameters<typeof selectionText>[0]) => selectionText(code).split('\ntwo\n')[0]!.split('\n');

test('a file says its folder, and whether the lines are as on disk or only in the editor', () => {
  const at = (place: string, unsaved: boolean) => head(ofFile(lines, { place, path: 'src/due.ts', unsaved }))[1];
  assert.equal(at('project:relay/fix', false), 'folder relay/fix, as on disk');
  assert.equal(at('project:relay', true), 'folder relay, as in the editor, not saved');
  assert.equal(at('ssh:attic', false), 'on the computer attic, as on disk');
  assert.equal(at('downloads', false), 'folder downloads, as on disk');
});

test("a job's file says its side by name and commit; the left one has the name before", () => {
  const job = { id: 'relay-1', base: A, head: B };
  const file = { path: 'new.ts', from: 'old.ts' };
  assert.deepEqual(head(ofJob({ ...lines, side: 'after' }, file, job)), [
    'new.ts, lines 2 to 3',
    'right side: coding job relay-1, commit bbbbbbb',
    'compared with: before the job, commit aaaaaaa',
  ]);
  assert.deepEqual(head(ofJob({ ...lines, side: 'before' }, file, job)), [
    'old.ts, lines 2 to 3',
    'left side: before the job, commit aaaaaaa',
    'compared with: coding job relay-1, commit bbbbbbb',
  ]);
});

test('a comparison names both versions; since the split it compares with the commit both have', () => {
  const side = (name: string, commit: string | null, uncommitted = false, ref?: string) => ({
    side: name,
    commit,
    uncommitted,
    ...(ref && { ref }),
  });
  const [main, fix] = [side('main', A, false, 'origin/main'), side('worktree:fix', B, true)];
  const at = (over: Partial<Parameters<typeof ofComparison>[2]>, which: 'before' | 'after' = 'after') =>
    head(
      ofComparison(
        { ...lines, side: which },
        { path: 'due.ts' },
        { from: main, to: fix, way: 'everything', common: C, ...over },
      ),
    ).slice(1);
  assert.deepEqual(at({}), [
    'right side: worktree fix, commit bbbbbbb, as on disk',
    'compared with: origin/main, commit aaaaaaa',
  ]);
  assert.deepEqual(at({ way: 'since-split' }, 'before'), [
    'left side: where it split from origin/main, commit ccccccc',
    'compared with: worktree fix, commit bbbbbbb, as on disk',
  ]);
  assert.deepEqual(at({ from: side(`commit:${A}`, A), to: side('checkout', null, true) }), [
    "right side: the project's own folder, as on disk",
    'compared with: commit aaaaaaa',
  ]);
  assert.deepEqual(at({ to: side('branch:fix/a', B) })[0], 'right side: fix/a, commit bbbbbbb');
});

test('too long a selection goes without its text', () => {
  const long = ofFile(
    { firstLine: 1, lastLine: 401, text: Array(401).fill('x').join('\n') },
    { place: 'home', path: 'a', unsaved: false },
  );
  assert.equal(long.text, undefined);
});
