// B-513: a carried batch's River band reads carried from / carried to (en) and portato da / portato a (it), never
// "skipped in" or "portato in". Read from the real bundles.
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { messages } from '../web/src/i18n.ts';

it('B-513: the carried band words read carried from / carried to in English', () => {
  assert.equal(messages.en.rvBandFrom, 'carried from');
  assert.equal(messages.en.rvBandTo, 'carried to');
});

it('B-513: the carried band words read portato da / portato a in Italian', () => {
  assert.equal(messages.it.rvBandFrom, 'portato da');
  assert.equal(messages.it.rvBandTo, 'portato a');
});
