// B-314: the pin list is Pinned / Fissati, never Now; Now stays for the current time only (owner 2026-12-11: "now is
// now"). Read from the real Italian and English bundles.
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { messages } from '../web/src/i18n.ts';

/** Every string that names the pin list or the pin action. */
const PIN_LIST_KEYS = [
  'wgNow',
  'wgNowWhat',
  'wgNowEmpty',
  'wgArrangeWhat',
  'wgArrangeHint',
  'wgArrangeLane',
  'wgNowRemoveDone',
  'wgNowLine',
  'wgPinNow',
  'wgUnpin',
  'tlNow',
  'ffPins',
] as const;

it('names the pin list Pinned / Fissati, in Italian and English', () => {
  assert.equal(messages.en.wgNow, 'Pinned');
  assert.equal(messages.it.wgNow, 'Fissati');
  assert.equal(messages.en.tlNow, 'Pinned');
  assert.equal(messages.it.tlNow, 'Fissati');
  assert.equal(messages.en.wgPinNow, 'Pin');
  assert.equal(messages.it.wgPinNow, 'Fissa');
});

it('never says Now, Adesso or Ora in a string that names the pin list', () => {
  for (const [language, t] of Object.entries(messages)) {
    for (const key of PIN_LIST_KEYS) {
      const text = (t as Record<string, string>)[key];
      assert.ok(text, `${language}.${key} exists`);
      assert.doesNotMatch(text, /\b(now|adesso|ora)\b/i, `${language}.${key}: ${text}`);
    }
  }
});

it('keeps Now for the current time', () => {
  assert.equal(messages.en.rvToNow, 'Now');
  assert.equal(messages.it.rvToNow, 'Adesso');
  assert.equal(messages.en.qfNow, 'Now');
  assert.equal(messages.en.ffColBefore, 'Now');
});
