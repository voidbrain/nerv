// B-529-T01: a wait the queue health and the batch note both say reads once in the band's note. Invented words.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { joinNote } from '../src/river-reasons.ts';

describe('B-529-T01 the band note says a wait once', () => {
  it('equal health wait and batch note: said once', () => {
    const wait = 'waits for you to reconcile (nerv eva reconcile)';
    assert.equal(joinNote([wait, wait, 'stops after 2']), `${wait} · stops after 2`);
  });

  it('two different texts both stay, in order', () => {
    assert.equal(joinNote(['waits for a merge', 'a note from the batch']), 'waits for a merge · a note from the batch');
  });
});
