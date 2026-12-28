// F-011-T20: beside Claude's switch on the Models page, what "Local" means for one question, in both languages.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LOCAL_MEANS } from '../web/src/local-means.ts';

test('the page says what Local means', () => {
  assert.match(
    LOCAL_MEANS.en,
    /a model on your own computers answers, and nothing of the question goes to Claude; your other NERV computers may still check an action\. One exception for now: an action that you approve to run on another of them is checked by that computer’s own settings, and Claude can be among its judges\./,
  );
  assert.match(
    LOCAL_MEANS.it,
    /risponde un modello sui tuoi computer e niente della domanda va a Claude; gli altri tuoi computer con NERV possono comunque controllare un’azione\. Per ora c’è un’eccezione: un’azione che approvi su un altro di questi computer è controllata secondo le impostazioni di quel computer, e tra i suoi giudici può esserci Claude\./,
  );
});
