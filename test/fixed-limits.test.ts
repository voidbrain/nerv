// F-256-T73: a fixed limit says what happens when it is reached, and is a finding of the project keeper at 80 %.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { limitReading, pullRequestLimits, type FixedLimit } from '../src/fixed-limits.ts';
import { keeperReaders } from '../src/keeper-readers.ts';
import type { Reading } from '../src/keeper.ts';
import { LandingRounds } from '../src/landing-rounds.ts';
import { inItalian } from '../src/notice-italian.ts';
import { OPEN_ABOVE_LIMIT } from '../src/open-pr-limit.ts';
import { DRAFT_PR_CAP, DRAFTS_IN_ALL, OPEN_PR_LIMIT } from '../src/queues.ts';
import { keeperWorld } from './fixtures/keeper-round.ts';

const found = (r: Reading | undefined) => (r && 'found' in r ? r.found : assert.fail(`not read: ${JSON.stringify(r)}`));
const unread = (r: Reading | undefined) => (r && 'unread' in r ? r.unread : assert.fail(`read: ${JSON.stringify(r)}`));
const ids = (r: Reading | undefined) => found(r).map((f) => f.subject);
const [ready] = pullRequestLimits();
const limit = (over: Partial<FixedLimit> = {}): FixedLimit => ({ ...ready!, ...over });

test('a limit without its words, or without their Italian, is refused', () => {
  for (const whenReached of ['', '   ', 'invented words that nobody translated'])
    assert.throws(() => limitReading([limit({ whenReached })], { open: 0 }), /ready-prs.*what happens/);
  assert.deepEqual(limitReading([limit()], { open: 0 }), { found: [] });
});

test('each limit of the pull requests is a finding at 80 % and not under it', () => {
  const limits = pullRequestLimits();
  assert.deepEqual(
    limits.map((l) => l.max),
    [OPEN_PR_LIMIT, DRAFT_PR_CAP, DRAFTS_IN_ALL, OPEN_PR_LIMIT + OPEN_ABOVE_LIMIT],
  );
  const still = (n: number) => Array.from({ length: n }, (_, i) => ({ pr: i + 1, who: 'owner' as const }));
  assert.deepEqual(ids(limitReading(limits, { open: 7, drafts: 7, still: still(16) })), []);
  assert.deepEqual(ids(limitReading(limits, { open: 8 })), ['ready-prs']);
  assert.deepEqual(ids(limitReading(limits, { open: 0, drafts: 8 })), ['moving-drafts']);
  assert.deepEqual(ids(limitReading(limits, { open: 0, drafts: 7, still: still(17) })), ['all-drafts']);
  assert.deepEqual(ids(limitReading(limits, { open: 12 })), ['ready-prs'], 'one that is reached stays a finding');
  // The number the owner set counts, not the one in the code.
  assert.deepEqual(ids(limitReading(pullRequestLimits(20), { open: 15 })), []);
  assert.deepEqual(ids(limitReading(pullRequestLimits(20), { open: 16 })), ['ready-prs']);
});

test('F-185-T76: all open ones together are a limit of their own, those that no landing can take too', () => {
  const some = (n: number) => Array.from({ length: n }, (_, i) => ({ pr: i + 1, who: 'owner' as const }));
  const limits = pullRequestLimits(20); // 50 in all, near at 40
  const open = (stuck: number) => ({ open: 10, stuck: some(stuck), drafts: 5, still: some(5) });
  assert.deepEqual(ids(limitReading(limits, open(19))), []);
  assert.deepEqual(ids(limitReading(limits, open(20))), ['all-open']);
  const [near] = found(limitReading(limits, open(20)));
  assert.match(near!.what, /at 40 of 50\. When it is reached, the queues take no new step/);
  assert.doesNotMatch(inItalian(near!.what), /\b(the|queues|open|reached|landing)\b/);
  assert.match(pullRequestLimits()[0]!.name, /that a landing can take/);
});

test('a finding says how much is used and what happens then, in both languages', () => {
  const all = found(limitReading(pullRequestLimits(), { open: 8, drafts: 9, still: [] }));
  assert.match(all[0]!.what, /at 8 of 10\. When it is reached, the queues take no new step/);
  assert.match(inItalian(all[0]!.what), /è a 8 su 10\. Quando è raggiunto, le code non prendono altri passi/);
  const many = { open: 9, drafts: 9, still: Array.from({ length: 20 }, (_, i) => ({ pr: i, who: 'owner' as const })) };
  for (const f of found(limitReading(pullRequestLimits(), many)))
    assert.doesNotMatch(inItalian(f.what), /\b(the|queues|drafts|open|reached)\b/, f.what);
});

test('limits that were not measured say so by name, and are never in order', () => {
  const why = unread(limitReading(pullRequestLimits(), { open: null, why: 'invented silence' }));
  assert.match(why, /invented silence/);
  for (const l of pullRequestLimits()) assert.ok(why.includes(l.name), l.name);
});

const NOW = new Date('2030-01-08T09:00:00Z');
const failed = { state: 'failed' as const, reason: 'not asked' };
const rows = (ready: number, drafts: number) =>
  Array.from({ length: ready + drafts }, (_, i) => ({
    number: i + 1,
    updated_at: NOW.toISOString(),
    ref: `b${i}`,
    draft: i >= ready,
  }));
const look = async (gh: () => Promise<string>, over: Partial<Parameters<typeof keeperReaders>[0]> = {}) => {
  const readers = keeperReaders({
    index: { liveIndexHealth: async () => failed, liveIndexGaps: async () => failed },
    folders: () => [],
    known: () => ['alpha'],
    gh,
    now: () => NOW,
    ...over,
  });
  await readers.projects();
  return (await readers.look('alpha', { night: false }))['limits-near'];
};

test('the join: the keeper reads the limits from the open pull requests of each project', async () => {
  const answer = (ready: number, drafts: number) => async () => JSON.stringify(rows(ready, drafts));
  assert.deepEqual(ids(await look(answer(7, 7))), []);
  assert.deepEqual(ids(await look(answer(8, 8))), ['ready-prs', 'moving-drafts']);
  assert.deepEqual(ids(await look(answer(8, 0), { prLimit: () => 20 })), []);
  // A draft that waits for the owner does not count among those that move, as for the queues.
  const db = new DatabaseSync(':memory:');
  new LandingRounds(db);
  db.prepare("INSERT INTO landing_rounds(repo,started,prs,said) VALUES('alpha',?,?,?)").run(
    NOW.toISOString(),
    JSON.stringify([{ pr: 8, lands: false, why: "waits for the owner's answer: x", since: NOW.toISOString() }]),
    NOW.toISOString(),
  );
  assert.deepEqual(ids(await look(answer(0, 8), { db: () => db })), []);
});

test('the join: GitHub silent, or without the drafts, leaves the limits unread', async () => {
  const refused = async () => {
    throw new Error('invented refusal');
  };
  assert.match(unread(await look(refused)), /invented refusal/);
  assert.match(unread(await look(async () => '[{"number":7,"updated_at":"2030-01-08T08:00:00Z"}]')), /drafts/);
});

test('a limit that is near never starts a repair, however long it stands', () => {
  const w = keeperWorld();
  const reading = limitReading(pullRequestLimits(), { open: 9 });
  for (const day of ['10', '11', '20', '30']) {
    const at = `2030-03-${day}T01:00:00Z`;
    w.look('alpha', 'limits-near', reading, at);
    w.round.repairs.settle(new Date(at));
    assert.deepEqual(w.offered(), [], day);
    assert.deepEqual(w.round.repairs.repairs(), [], day);
  }
  assert.equal(w.outcome()[0]?.outcome, 'by-itself');
});
