// F-011-T20: beside Claude's switch on the Models page, what "Local" means for one question, in both languages.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LOCAL_MEANS } from '../web/src/local-means.ts';

test('the page says what Local means', () => {
  assert.match(
    LOCAL_MEANS.en,
    /a model on your own computers answers, and nothing of the question goes to Claude; your other NERV computers may still check an action\./,
  );
  assert.match(
    LOCAL_MEANS.it,
    /risponde un modello sui tuoi computer e niente della domanda va a Claude; gli altri tuoi computer con NERV possono comunque controllare un’azione\./,
  );
});
