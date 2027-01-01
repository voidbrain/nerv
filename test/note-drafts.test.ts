import assert from 'node:assert/strict';
import test from 'node:test';
import { countOpenPrs } from '../src/open-prs.ts';
import { prWaitText } from '../src/job-rules.ts';
import { DRAFT_PR_CAP, DRAFTS_IN_ALL, NOTE_PR_CAP, prWait, type OpenPrCount } from '../src/queues.ts';

// F-185-T54: a draft that changes only records (docs/work) is a note: it never fills the limit of drafts, and has a
// limit of its own. The files it changes decide, not the words of its step.
const notes = (numbers: number[], path = 'docs/work/tasks/F-1-T01.json') =>
  numbers.map((number) => ({ number, isDraft: true, changedFiles: 1, files: [{ path }] }));
const code = (numbers: number[]) =>
  numbers.map((number) => ({ number, isDraft: true, changedFiles: 1, files: [{ path: 'src/a.ts' }] }));
const count = (list: unknown[]) => countOpenPrs('nerv', () => JSON.stringify(list));

test('four note drafts at the limit of ten leave the limit free', () => {
  const c = count([...notes([101, 102, 103, 104]), ...code([201, 202, 203, 204, 205, 206])]);
  assert.deepEqual(c, { open: 0, drafts: 6, notes: 4 });
  assert.equal(prWait('nerv', c), null);
});

test('a draft that changes a record and a source file is not a note', () => {
  const mixed = {
    number: 1,
    isDraft: true,
    changedFiles: 2,
    files: [{ path: 'docs/work/tasks/F-1-T01.json' }, { path: 'src/a.ts' }],
  };
  assert.deepEqual(count([mixed]), { open: 0, drafts: 1 });
});

test('a draft with no file list is not a note', () => {
  assert.deepEqual(count([{ number: 1, isDraft: true }]), { open: 0, drafts: 1 });
});

test('a draft whose list of files is cut is not a note: GitHub names 100 of them at most', () => {
  const files = Array.from({ length: 100 }, (_, i) => ({ path: `docs/work/tasks/F-${i}-T01.json` }));
  const cut = { number: 1, isDraft: true, files };
  assert.deepEqual(count([{ ...cut, changedFiles: 101 }]), { open: 0, drafts: 1 });
  assert.deepEqual(count([cut]), { open: 0, drafts: 1 }, 'nor one whose number of files is not known');
  assert.deepEqual(count([{ ...cut, changedFiles: 100 }]), { open: 0, notes: 1 });
  let asked: string[] = [];
  countOpenPrs('nerv', (args) => ((asked = args), '[]'));
  assert.ok(asked.join(' ').includes('changedFiles'), 'the number of files is asked for');
});

test('the wait at the limit of the notes says that these are records only', () => {
  const wait = prWait('nerv', count(notes(Array.from({ length: NOTE_PR_CAP }, (_, i) => i + 1))))!;
  assert.equal(prWaitText(wait, 'en'), 'nerv has 20 draft PRs (cap 20): fix or close some; these change records only');
  assert.equal(
    prWaitText(wait, 'it'),
    'nerv ha 20 PR in bozza (tetto 20): sistemane o chiudine; queste cambiano solo i record del lavoro',
  );
  const drafts = prWait('nerv', count(code([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])))!;
  assert.doesNotMatch(prWaitText(drafts, 'en'), /records/);
});

test('note drafts have a limit of their own', () => {
  const many = Array.from({ length: NOTE_PR_CAP }, (_, i) => i + 1);
  const wait = prWait('nerv', count(notes(many)));
  assert.equal(wait?.drafts, NOTE_PR_CAP);
  assert.equal(wait?.draftCap, NOTE_PR_CAP);
  assert.equal(prWait('nerv', count(notes(many.slice(1)))), null);
});

test('note drafts count in the limit of all drafts: each kind under its own limit can still be too many together', () => {
  const many = (n: number) => Array.from({ length: n }, (_, i) => i + 1);
  const c = count([...notes(many(NOTE_PR_CAP - 1)), ...code(many(DRAFT_PR_CAP - 1).map((n) => 100 + n))]);
  assert.equal(prWait('nerv', c), null, '28 of 30');
  const still = [1, 2].map((n) => ({ pr: 200 + n, who: 'owner' as const }));
  const wait = prWait('nerv', { ...c, still } as OpenPrCount);
  assert.equal(wait?.drafts, DRAFTS_IN_ALL);
  assert.equal(wait?.draftCap, DRAFTS_IN_ALL);
});
