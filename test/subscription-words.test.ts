// F-154-T08: beside Turn on, the page says when the subscription can cost extra money, in both languages.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SUBSCRIPTION_WORDS } from '../web/src/subscription-words.ts';

test('the text beside Turn on says when paid extra use can begin and what excludes it', () => {
  assert.match(
    SUBSCRIPTION_WORDS.en.how,
    /Paid extra use can begin with a question that starts just under the limit\./,
  );
  assert.match(SUBSCRIPTION_WORDS.en.how, /Only turning usage credits off on claude\.ai excludes it\./);
  assert.match(
    SUBSCRIPTION_WORDS.it.how,
    /L’uso extra a pagamento può cominciare con una domanda che parte appena sotto il limite\./,
  );
  assert.match(SUBSCRIPTION_WORDS.it.how, /Solo spegnere i crediti d’uso \(usage credits\) su claude\.ai lo esclude\./);
  const note = readFileSync(new URL('../docs/decisions/claude-subscription-route.md', import.meta.url), 'utf8');
  assert.match(
    note.replaceAll(/\s+/g, ' '),
    /Paid extra use can begin .* Only turning usage credits off on claude\.ai excludes it\./,
  );
});

test('on a computer with Windows the page says that this way is not available there', () => {
  assert.match(SUBSCRIPTION_WORDS.en.onWindows, /^Not available on Windows\. .*this computer.*API/);
  assert.match(SUBSCRIPTION_WORDS.it.onWindows, /^Non disponibile su Windows\. .*questo computer.*API/);
});
