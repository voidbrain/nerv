// F-185-T76: the limit on ready pull requests counts what a landing can take. A ready one that failed, conflicts or waits
// for the owner is named with the role that takes it next, and counts only towards the higher limit on all open ones,
// which is told to the owner with the list. Invented data only.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { prWaitText } from '../src/job-rules.ts';
import { countOpenPrs } from '../src/open-prs.ts';
import { prWait } from '../src/open-pr-limit.ts';
import { prWaitText as pageText } from '../src/queue-page-words.ts';
import { RoomAsks } from '../src/queue-room.ts';
import { queueBatchText } from '../src/queue-batch-text.ts';
import { QueueStore } from '../src/queue-store.ts';
import { Store } from '../src/store.ts';
import { HOLDS_UP_WORDS } from '../web/src/holds-up-words.ts';

const NOW = new Date('2030-03-10T12:00:00Z');
const upTo = (n: number, from = 1) => Array.from({ length: n }, (_, i) => from + i);
type Who = 'owner' | 'project-keeper';
const count = (ready: number[], drafts: number[], still: [number, Who][]) =>
  countOpenPrs(
    'alpha',
    () =>
      JSON.stringify([
        ...ready.map((number) => ({ number, isDraft: false })),
        ...drafts.map((number) => ({ number, isDraft: true })),
      ]),
    new Map(still),
  );
const keeper = (numbers: number[]) => numbers.map((n): [number, Who] => [n, 'project-keeper']);

test('ready pull requests that cannot land hold no queue', () => {
  const c = count(upTo(25), [], [...keeper(upTo(14)), [15, 'owner']]);
  assert.equal(c.open, 10);
  assert.equal(prWait('alpha', c, 10), null);
});

test('those that can land hold it still, and the line names the others with who takes them next', () => {
  const wait = prWait('alpha', count(upTo(13), [], [...keeper([1]), [2, 'owner']]), 10)!;
  assert.equal(wait.open, 11);
  assert.match(
    prWaitText(wait, 'en'),
    /11 ready PRs \(limit 10\); not counted: #1 needs the project keeper, #2 needs you$/,
  );
  assert.match(
    prWaitText(wait, 'it'),
    /11 PR pronte.*fuori dal conto: #1 tocca al custode del progetto, #2 tocca a te$/,
  );
  const batch = new QueueStore(new Store(':memory:').db).freeze(1, ['alpha:F-001-T01'], NOW);
  assert.match(queueBatchText(batch, 1, wait), /not counted: #1 needs the project keeper, #2 needs you/);
});

test('a draft that cannot move is not named among the ready ones', () => {
  const wait = prWait('alpha', count(upTo(11), [90], keeper([90])), 10)!;
  assert.doesNotMatch(prWaitText(wait, 'en'), /#90/);
});

test('all the open ones together have a higher limit: thirty above the limit of the ready ones', () => {
  assert.equal(prWait('alpha', count(upTo(35), upTo(5, 90), keeper(upTo(35))), 10), null);
  const wait = prWait('alpha', count(upTo(36), upTo(5, 90), keeper(upTo(36))), 10)!;
  assert.deepEqual([wait.open, wait.limit, wait.all, wait.draftCap], [41, 40, true, undefined]);
  assert.match(prWaitText(wait, 'en'), /has 41 open PRs in all \(limit 40\); among them: #1 needs .* and 31 more$/);
  assert.match(prWaitText(wait, 'it'), /ha 41 PR aperte in tutto \(limite 40\); tra queste: #1 .* e altre 31$/);
});

test('the page says the same, for a queue that waits and for one that passes the project over', () => {
  const words = (language: 'en' | 'it') =>
    ({ rvPrWait: '', rvPrWaitDrafts: '', rvPrWaitUnknown: '', ...HOLDS_UP_WORDS[language] }) as never;
  const wait = prWait('alpha', count(upTo(41), [], keeper([1])), 10)!;
  assert.match(
    pageText(wait, 'Alpha', words('en'), 'en'),
    /^Waiting: Alpha has 41 open PRs in all \(limit 40\).*#1 needs the project keeper/,
  );
  assert.match(pageText(wait, 'Alpha', words('it'), 'it'), /^In attesa: Alpha ha 41 PR aperte in tutto/);
  const over = pageText({ ...wait, passed: true }, 'Alpha', words('en'), 'en');
  assert.match(
    over,
    /^Alpha is passed over: 41 open PRs in all, limit 40; among them: #1 .*\. Steps of other projects go first\.$/,
  );
  const ready = prWait('alpha', count(upTo(12), [], keeper([1])), 10)!;
  assert.match(
    pageText({ ...ready, passed: true }, 'Alpha', words('en'), 'en'),
    /11 ready PRs, limit 10; not counted: #1 needs the project keeper\. Steps of other projects go first\.$/,
  );
});

test('the owner is told once a day that the higher limit is reached, with the whole list, and not in quiet hours', () => {
  const rooms = new RoomAsks();
  const said: string[] = [];
  let quiet = true;
  const counts = new Map([
    ['alpha', count(upTo(41), [], [...keeper(upTo(8)), [9, 'owner']])],
    ['beta', count(upTo(12), [], [])],
  ]);
  const at = (hours: number) =>
    rooms.piles(
      counts,
      new Date(NOW.getTime() + hours * 3_600_000),
      { prLimit: 10, language: () => 'en', quiet: () => quiet },
      (text) => said.push(text),
    );
  at(0);
  assert.deepEqual(said, []);
  quiet = false;
  at(1);
  at(2);
  assert.equal(said.length, 1);
  assert.match(said[0]!, /alpha has 41 open pull requests \(limit 40\)/);
  assert.match(said[0]!, /#8 needs the project keeper, #9 needs you/);
  at(26);
  assert.equal(said.length, 2);
});

test('a notice that was not written is tried again', () => {
  const rooms = new RoomAsks();
  let tries = 0;
  const counts = new Map([['alpha', count(upTo(41), [], [])]]);
  const go = () =>
    rooms.piles(counts, NOW, { prLimit: 10, language: () => 'it' }, (_text, undo) => {
      tries++;
      undo();
    });
  go();
  go();
  assert.equal(tries, 2);
});
