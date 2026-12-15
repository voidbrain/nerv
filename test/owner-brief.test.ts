// F-208-T01 (owner 2026-12-11: "the to do and decide cards details dont clearly tell what the problem is and what to do /
// decide"): an owner step's details open with the problem, from its record's Issue, and what to do or decide, from its
// step JSON. Pure parts. Neutral invented data.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { decisionOptions, problemOf } from '../src/owner-brief.ts';

describe('F-208-T01 the problem is the first sentence of the record Issue', () => {
  it('reads the Issue section, plain, to its first sentence', () => {
    const md =
      '# F-001\n\n## Issue\n\nThe **paint** dries too slowly (see `docs/paint.md`). It also smells.\n\n## Check\n\nx.\n';
    assert.equal(problemOf(md), 'The paint dries too slowly (see docs/paint.md).');
  });
  it('keeps a quoted sentence whole and cuts a long one', () => {
    const md = '## Issue\n\nOwner: "the door sticks. fix it." Then more.\n';
    assert.equal(problemOf(md), 'Owner: "the door sticks. fix it." Then more.');
    const long = problemOf(`## Issue\n\n${'word '.repeat(100)}\n`)!;
    assert.ok(long.length <= 280 && long.endsWith('…'), long);
  });
  it('is null without an Issue section', () => {
    assert.equal(problemOf('# F-001\n\n## Check\n\nok.\n'), null);
    assert.equal(problemOf('## Issue\n\n## Check\n'), null);
  });
});

describe('F-208-T01 a decision lists its options, each in one line', () => {
  it('reads the lettered options of the acceptance line that has them', () => {
    const json = JSON.stringify({
      acceptance: [
        'Owner asked for a choice.',
        'Two options: (A) a blue door, painted twice (B-001); (B) a red door, kept as it is. The session recommends A',
      ],
    });
    assert.deepEqual(decisionOptions(json), ['A: a blue door, painted twice (B-001)', 'B: a red door, kept as it is.']);
  });
  it('has none without two lettered options, or for bad JSON', () => {
    assert.deepEqual(decisionOptions(JSON.stringify({ acceptance: ['Only (A) one option'] })), []);
    assert.deepEqual(decisionOptions('{'), []);
    assert.deepEqual(decisionOptions(JSON.stringify({ acceptance: 'x' })), []);
  });
});
