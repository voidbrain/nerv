import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { MayLand } from '../src/may-land.ts';
import { VerdictLook } from '../src/verdict-look.ts';

// B-653: a running lander read each of its PRs whole every 30 seconds, though next to nothing changed in between.
const START = Date.parse('2030-01-01T10:00:00Z');

function world() {
  const now = {
    ms: START,
    updated: START - 3_600_000,
    head: 'a'.repeat(40),
    own: ['approved'],
    down: false,
    edited: 0,
  };
  let said: MayLand = { verdict: 'APPROVE', head: now.head, why: null };
  let whole = 0;
  const look = new VerdictLook({
    gh: async (args) => {
      if (now.down) throw new Error('Command failed: gh');
      const since = /^repos\/voidbrain\/alpha\/issues\/7\/comments\?per_page=1&since=(\S+)$/.exec(args[1]!)?.[1];
      if (since) return now.edited >= Date.parse(since) ? '1\n' : '0\n';
      assert.match(args.join(' '), /^api repos\/voidbrain\/alpha\/pulls\/7 /, 'asked over REST, not GraphQL');
      return `${JSON.stringify([new Date(now.updated).toISOString(), 'open', now.head])}\n`;
    },
    mayLand: async () => {
      whole++;
      return said;
    },
    reviews: () => now.own,
    now: () => now.ms,
  });
  return {
    now,
    says: (verdict: MayLand['verdict']) => (said = { verdict, head: now.head, why: null }),
    /** Reads again after so many seconds; how often it was read whole for it, and what it said. */
    after: async (seconds: number) => {
      now.ms += seconds * 1000;
      const before = whole;
      const { verdict } = await look.read('alpha', 7);
      return [whole - before, verdict];
    },
  };
}

test('B-653: a PR that did not change is not read whole again every 30 seconds', async () => {
  const w = world();
  assert.deepEqual(await w.after(0), [1, 'APPROVE']);
  for (let i = 1; i < 10; i++) assert.deepEqual(await w.after(30), [0, 'APPROVE'], `look ${i}`);
  assert.deepEqual(await w.after(30), [1, 'APPROVE'], 'after five minutes it is read whole all the same');
});

test('B-653: changes asked for on GitHub, a new commit and a review of NERV itself are each seen at the next look', async () => {
  const w = world();
  await w.after(0);
  w.now.updated = w.now.ms + 10_000;
  w.says('CHANGES');
  assert.deepEqual(await w.after(30), [1, 'CHANGES']);
  w.now.updated -= 3_600_000;
  w.now.head = 'b'.repeat(40);
  w.says('NONE');
  assert.deepEqual(await w.after(30), [1, 'NONE']);
  w.now.own = ['approved', 'changes'];
  w.says('CHANGES');
  assert.deepEqual(await w.after(30), [1, 'CHANGES'], 'a verdict NERV has not written on GitHub yet');
});

test("B-653: a comment edited into a CHANGES is seen at the next look, though the PR's own time stays", async () => {
  const w = world();
  await w.after(0);
  assert.deepEqual(await w.after(90), [0, 'APPROVE']);
  w.now.edited = w.now.ms + 10_000;
  w.says('CHANGES');
  assert.deepEqual(await w.after(30), [1, 'CHANGES']);
});

test('B-653: a PR that changed a moment before it was read is read again: a comment of the same second may be missing', async () => {
  const w = world();
  w.now.updated = START;
  assert.deepEqual(await w.after(0), [1, 'APPROVE']);
  w.says('CHANGES');
  assert.deepEqual(await w.after(30), [1, 'CHANGES']);
});

test('B-653: a GitHub that does not answer throws, so the lander counts it as unread', async () => {
  const w = world();
  await w.after(0);
  w.now.down = true;
  await assert.rejects(w.after(30), /Command failed/);
});
