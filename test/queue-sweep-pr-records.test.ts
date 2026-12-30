// F-185-T47: the closing sweep closes steps, never the last open step of a record: a person reads what the record's
// Check asks and closes the record. Across the join, as test/queue-sweep-pr.test.ts: a real Store, the supervisor, a bare
// origin and a stand-in gh (test/fixtures/sweep-pr-world.ts). Invented steps.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { A, B, OPEN_SIBLING, file, task, world } from './fixtures/sweep-pr-world.ts';

describe('F-185-T47 the last open step of a record', { skip: process.platform === 'win32' }, () => {
  const closedSibling = { [OPEN_SIBLING]: task(OPEN_SIBLING, { status: 'closed', prs: [] }) };

  it('is left to a reader, with its reason', async () => {
    const w = world({ tasks: { ...closedSibling, [A]: task(A) } });
    w.finish({ [A]: 7 });
    await w.pass();
    assert.deepEqual([w.opened.length, w.branches().length], [0, 0]);
    assert.match(w.q.closing(1, 1)!.note!, /left open.*F-001-T01.*the last open step of its record/);
  });

  it('is not closed with a step that is still open in its record', async () => {
    const w = world({ tasks: { [A]: task(A) } });
    w.finish({ [A]: 7 });
    await w.pass();
    assert.deepEqual(w.changed(w.branches()[0]!), [file(A)]);
  });

  it('of two steps that would close a record together, one waits', async () => {
    const w = world({ tasks: { ...closedSibling, [A]: task(A), [B]: task(B, { prs: [{ pr: 8 }] }) } });
    w.finish({ [A]: 7, [B]: 8 });
    await w.pass();
    assert.deepEqual(w.changed(w.branches()[0]!), [file(A)]);
    assert.match(w.q.closing(1, 1)!.note!, /left open.*F-001-T02.*the last open step of its record/);
  });
});
