// B-646: the owner's yes at the Mac stays in the tab's memory while the owner goes from page to page, until a sign-out.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TerminalKeys } from '../web/src/terminal-keys.ts';

test('the keys of terminals without the guard stay for the tab and go at a sign-out', () => {
  let signOut = () => {};
  const keys = new TerminalKeys({
    onSignOut: (listener) => {
      signOut = listener;
      return () => {};
    },
  });
  keys.keep('one', 'first');
  keys.keep('two', 'second');
  keys.keep('one', 'newer');
  assert.deepEqual(keys.all(), { one: 'newer', two: 'second' });
  signOut();
  assert.deepEqual(keys.all(), {});
});
