import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ownLook } from '../src/own-look.ts';
import { ROLES } from '../src/keeper-duties.ts';
import type { LastDone, RoleTimes } from '../src/role-times.ts';

const NOW = new Date('2026-12-31T10:00:00.000Z');
const role = ROLES.find((r) => r.by?.length && r.seen && !r.step)!;
const seenAt = (at: string | null, result: LastDone['result']): RoleTimes => ({
  roles: { [role.id]: { at, result, read: 0, unread: 0, found: 0, next: null, since: at } },
  duties: {},
});

test('a look that the table of roles already answers is made by NERV, with what it saw and when', () => {
  const at = new Date(NOW.getTime() - 60_000).toISOString();
  const made = ownLook({ role: role.id }, seenAt(at, 'done'), NOW);
  assert.equal(made.answered, true);
  assert.ok(made.answered && made.saw.includes(at));
  assert.ok(made.answered && made.saw.includes(role.id));
});

test('a look that the data do not answer stays open, with what to look at', () => {
  const made = ownLook({ role: role.id }, seenAt(null, null), NOW);
  assert.equal(made.answered, false);
  assert.ok(!made.answered && made.lookAt.includes(role.id));
});

test('a role that was seen failing is not answered', () => {
  const at = new Date(NOW.getTime() - 60_000).toISOString();
  assert.equal(ownLook({ role: role.id }, seenAt(at, 'failed'), NOW).answered, false);
});

test('a role that does not exist stays open and names it', () => {
  const made = ownLook({ role: 'nobody' }, seenAt(null, null), NOW);
  assert.equal(made.answered, false);
  assert.ok(!made.answered && made.lookAt.includes('nobody'));
});
