// F-011-T20: beside Claude's switch on the Models page, what "Local" means for one question, in both languages.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LOCAL_MEANS } from '../web/src/local-means.ts';

test('the page says what Local means', () => {
  assert.match(
    LOCAL_MEANS.en,
    /a model on your own computers answers, and nothing of the question goes to Claude or to a judge on your other NERV computers\. Two exceptions, each only when you approve it: a coding job gives its text to the model that writes the code, and that can be Claude; an action on another of these computers is checked for now by that computer’s own settings, and Claude can be among its judges\./,
  );
  assert.match(
    LOCAL_MEANS.it,
    /risponde un modello sui tuoi computer e niente della domanda va a Claude o a un giudice sugli altri tuoi computer con NERV\. Due eccezioni, ognuna solo se la approvi: un lavoro di programmazione dà il suo testo al modello che scrive il codice, che può essere Claude; un’azione su un altro di questi computer per ora è controllata secondo le impostazioni di quel computer, e tra i suoi giudici può esserci Claude\./,
  );
});
