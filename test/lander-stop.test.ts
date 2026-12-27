// F-191-T11: automatic landing asks the lander at NERV's start, so a stop can come while a review verdict is still
// being read; the database is closed by then, and reading the next row threw and ended the nervous process.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { it } from 'node:test';
import { Lander } from '../src/lander.ts';

it('a stop while a review verdict is read ends quietly, with the database closed', async () => {
  const db = new DatabaseSync(':memory:');
  let answer!: (v: null) => void;
  let asked!: () => void;
  const reading = new Promise<void>((resolve) => (asked = resolve));
  const lander = new Lander({
    db,
    checkout: () => process.cwd(),
    notify: () => assert.fail('nothing is said at a stop'),
    readVerdict: () => {
      asked();
      return new Promise((resolve) => (answer = resolve));
    },
  });
  lander.request({ repo: 'alpha', pr: 1, head: 'a'.repeat(40) }, 'one', 'queue');
  await reading;
  const settled = lander.settled('alpha');
  lander.stop();
  db.close();
  answer(null);
  await settled;
});
