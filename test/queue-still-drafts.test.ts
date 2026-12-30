// F-185-T48: the limit of ten drafts counts only drafts that still move. One that cannot become ready by itself (a red
// check, a conflict, an answer of the owner, a security finding) is not counted, and is named with who has to act. What
// the lander's last round and the reviews wrote is read from NERV's own database. Invented data only.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { prWaitText } from '../src/job-rules.ts';
import { Lander } from '../src/lander.ts';
import { LandingRounds } from '../src/landing-rounds.ts';
import { countOpenPrs } from '../src/open-prs.ts';
import { PrReviews } from '../src/pr-reviews.ts';
import { QueueStore, queueBatchText } from '../src/queue-store.ts';
import { prWait } from '../src/queues.ts';
import { stillDrafts } from '../src/still-drafts.ts';
import { Store } from '../src/store.ts';

const NOW = new Date('2030-03-10T12:00:00Z');
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000);

/** NERV's database after a round of the lander that said this of each pull request. */
function world(words: Record<number, string>, at = ago(5)) {
  const { db } = new Store(':memory:');
  new Lander({ db, checkout: () => undefined, notify: () => undefined }).stop();
  const rounds = new LandingRounds(db);
  rounds.begin('alpha', at);
  rounds.end('alpha', { prs: Object.entries(words).map(([pr, why]) => ({ pr: Number(pr), lands: false, why })) }, at);
  return { db, rounds };
}
/** A review of the pull request that asks for changes. */
function changes(db: Store['db'], pr: number, security: boolean) {
  const reviews = new PrReviews(db);
  const key = { repo: 'alpha', pr, head: 'a'.repeat(40), base: 'main' };
  const row = reviews.ask({ ...key, class: 'design', builders: [] }, ago(30));
  reviews.begins(row.id, { reader: `r${pr}`, model: 'm', why: 'w' }, ago(20));
  const finding = { where: 'src/a.ts', what: 'Invented.', blocking: true, security };
  reviews.says(row.id, `r${pr}`, { verdict: 'CHANGES', findings: [finding], tokens: 1 }, ago(10));
}
const list =
  (drafts: number[], ready = 2) =>
  () =>
    JSON.stringify([
      ...drafts.map((number) => ({ number, isDraft: true })),
      ...Array.from({ length: ready }, (_, i) => ({ number: 900 + i, isDraft: false })),
    ]);
const upTo = (n: number) => Array.from({ length: n }, (_, i) => i + 1);

const RED = 'it is a draft: a check is red: build';
const CONFLICT = 'it is a draft: it conflicts with main';
const OWNER = "waits for the owner's answer: F-001-T01";

test('ten drafts of which four cannot move hold no queue; each is known with who has to act', () => {
  const { db } = world({
    1: RED,
    2: CONFLICT,
    3: OWNER,
    4: 'changes requested',
    5: 'it is a draft: its checks still run',
  });
  changes(db, 4, true);
  const count = countOpenPrs('alpha', list(upTo(10)), stillDrafts(db, 'alpha', NOW));
  assert.deepEqual(count, {
    open: 2,
    drafts: 6,
    still: [
      { pr: 1, who: 'project-keeper' },
      { pr: 2, who: 'project-keeper' },
      { pr: 3, who: 'owner' },
      { pr: 4, who: 'owner' },
    ],
  });
  assert.equal(prWait('alpha', count), null);
});

test('ten that move hold it still, and the wait names the others with who has to act, in both languages', () => {
  const { db } = world({ 1: RED, 3: OWNER });
  const wait = prWait('alpha', countOpenPrs('alpha', list(upTo(12)), stillDrafts(db, 'alpha', NOW)))!;
  assert.equal(wait.drafts, 10);
  assert.match(
    prWaitText(wait, 'en'),
    /10 draft PRs \(cap 10\).*not counted: #1 needs the project keeper, #3 needs you$/,
  );
  assert.match(
    prWaitText(wait, 'it'),
    /10 PR in bozza.*fuori dal conto: #1 tocca al custode del progetto, #3 tocca a te$/,
  );
  const batch = new QueueStore(db).freeze(1, ['alpha:F-001-T01'], NOW);
  assert.match(queueBatchText(batch, 1, wait), /not counted: #1 needs the project keeper, #3 needs you/);
});

test('changes a review asks for are a repair; a security finding is the owner’s', () => {
  const { db } = world({ 1: 'changes requested', 2: 'changes requested' });
  changes(db, 1, false);
  changes(db, 2, true);
  assert.deepEqual(
    [...stillDrafts(db, 'alpha', NOW)],
    [
      [1, 'project-keeper'],
      [2, 'owner'],
    ],
  );
});

test('a draft that its reader, its maker or somebody else has still moves, and counts', () => {
  const moving = ['it is a draft', 'it is a draft: its checks still run', 'its review has not begun'];
  const { db } = world({ 1: moving[0]!, 2: moving[1]!, 3: moving[2]!, 4: 'not ours: somebody opened it' });
  assert.equal(stillDrafts(db, 'alpha', NOW).size, 0);
});

test('what the lander said over an hour ago, or of another project, takes no draft out of the count', () => {
  assert.equal(stillDrafts(world({ 1: RED }, ago(61)).db, 'alpha', NOW).size, 0);
  assert.equal(stillDrafts(world({ 1: RED }).db, 'beta', NOW).size, 0);
  // The rounds go on, and none could read the pull requests for over an hour: the words are the old ones.
  const { db, rounds } = world({ 1: RED }, ago(90));
  for (const at of [ago(80), ago(5)]) {
    rounds.begin('alpha', at);
    rounds.end('alpha', { prs: null, error: 'GitHub did not answer' }, at);
  }
  assert.equal(stillDrafts(db, 'alpha', NOW).size, 0);
  assert.equal(stillDrafts(new Store(':memory:').db, 'alpha', NOW).size, 0, 'no round yet');
});

test('a round that runs now keeps what the last one said', () => {
  const { db, rounds } = world({ 1: RED });
  rounds.begin('alpha', ago(1));
  assert.equal(stillDrafts(db, 'alpha', NOW).get(1), 'project-keeper');
});

test('words of the lander stay old when its next rounds never end, or NERV was stopped in them', () => {
  for (const cut of [false, true]) {
    const { db, rounds } = world({ 1: RED }, ago(600));
    for (const at of [ago(300), ago(200), ago(20), ago(5)]) {
      rounds.begin('alpha', at);
      if (cut) rounds.interrupted(at);
    }
    assert.equal(stillDrafts(db, 'alpha', NOW).size, 0, cut ? 'cut by a stop' : 'without an end');
  }
});

test('a table made in the night of 30 December, which does not hold since when it is unread, gets that column', () => {
  const { db } = world({ 1: RED });
  db.exec('ALTER TABLE landing_rounds DROP COLUMN unread');
  const rounds = new LandingRounds(db);
  rounds.begin('alpha', ago(2));
  rounds.end('alpha', { error: 'GitHub did not answer' }, ago(2));
  assert.deepEqual({ ...db.prepare('SELECT error FROM landing_rounds').get() }, { error: 'GitHub did not answer' });
});

test('a table of before, which does not hold when the words were written, takes no draft out', () => {
  const { db } = world({ 1: RED });
  db.exec('ALTER TABLE landing_rounds DROP COLUMN said');
  assert.equal(stillDrafts(db, 'alpha', NOW).size, 0);
  const rounds = new LandingRounds(db);
  assert.equal(stillDrafts(db, 'alpha', NOW).size, 0, 'the column is there, and nobody said when');
  rounds.begin('alpha', ago(4));
  rounds.end('alpha', { prs: [{ pr: 1, lands: false, why: RED }] }, ago(4));
  assert.equal(stillDrafts(db, 'alpha', NOW).size, 1);
});

test('thirty drafts in all hold the queues, however few of them move; a long list is cut', () => {
  const words = Object.fromEntries(upTo(40).map((n) => [n, RED]));
  const still = stillDrafts(world(words).db, 'alpha', NOW);
  assert.equal(prWait('alpha', countOpenPrs('alpha', list(upTo(29)), still)), null);
  const wait = prWait('alpha', countOpenPrs('alpha', list(upTo(30)), still))!;
  assert.match(
    prWaitText(wait, 'en'),
    /has 30 draft PRs \(cap 30\): fix or close some; among them: #1 needs .* and 25 more$/,
  );
  assert.match(prWaitText(wait, 'it'), /; tra queste: #1 .* e altre 25$/);
  const moving = Array.from({ length: 10 }, (_, i) => 100 + i);
  const long = prWait('alpha', countOpenPrs('alpha', list([...upTo(12), ...moving]), still))!;
  assert.match(prWaitText(long, 'en'), /not counted: #1 needs .*#5 needs the project keeper and 7 more$/);
  assert.match(prWaitText(long, 'it'), / e altre 7$/);
});
