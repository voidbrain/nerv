import assert from 'node:assert/strict';
import test from 'node:test';
import { countOpenPrs } from '../src/open-prs.ts';
import { NOTE_PR_CAP, prWait } from '../src/queues.ts';

// F-185-T54: a draft that changes only records (docs/work) is a note: it never fills the limit of drafts, and has a
// limit of its own. The files it changes decide, not the words of its step.
const notes = (numbers: number[], path = 'docs/work/tasks/F-1-T01.json') =>
  numbers.map((number) => ({ number, isDraft: true, files: [{ path }] }));
const code = (numbers: number[]) => numbers.map((number) => ({ number, isDraft: true, files: [{ path: 'src/a.ts' }] }));
const count = (list: unknown[]) => countOpenPrs('nerv', () => JSON.stringify(list));

test('four note drafts at the limit of ten leave the limit free', () => {
  const c = count([...notes([101, 102, 103, 104]), ...code([201, 202, 203, 204, 205, 206])]);
  assert.deepEqual(c, { open: 0, drafts: 6, notes: 4 });
  assert.equal(prWait('nerv', c), null);
});

test('a draft that changes a record and a source file is not a note', () => {
  const mixed = { number: 1, isDraft: true, files: [{ path: 'docs/work/tasks/F-1-T01.json' }, { path: 'src/a.ts' }] };
  assert.deepEqual(count([mixed]), { open: 0, drafts: 1 });
});

test('a draft with no file list is not a note', () => {
  assert.deepEqual(count([{ number: 1, isDraft: true }]), { open: 0, drafts: 1 });
});

test('note drafts have a limit of their own', () => {
  const many = Array.from({ length: NOTE_PR_CAP }, (_, i) => i + 1);
  const wait = prWait('nerv', count(notes(many)));
  assert.equal(wait?.drafts, NOTE_PR_CAP);
  assert.equal(wait?.draftCap, NOTE_PR_CAP);
  assert.equal(prWait('nerv', count(notes(many.slice(1)))), null);
});
