// F-174-T43: before the owner presses Connect, the page says what the connection does not protect from, in both languages.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TALK_WORDS } from '../web/src/agents-talk-words.ts';

test('the text before Connect says who else could read or answer', () => {
  assert.match(
    TALK_WORDS.en.why,
    /Another program running in a terminal on this computer could read or answer in the connection\./,
  );
  assert.match(
    TALK_WORDS.it.why,
    /Un altro programma aperto in un terminale su questo computer potrebbe leggere o rispondere nel collegamento\./,
  );
});
