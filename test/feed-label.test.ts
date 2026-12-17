// B-429-T01: the Workshop header does not say live while the index is stale.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { messages } from '../web/src/i18n.ts';
import { feedLabel } from '../src/feed-label.ts';

describe('feedLabel', () => {
  for (const [language, live] of [
    ['en', 'Connected · live'],
    ['it', 'Connesso · in diretta'],
  ] as const) {
    const words = messages[language];
    it(`${language}: says live while the index answers`, () => {
      assert.equal(feedLabel({ mode: 'stream', problem: false, indexStale: false }, words), live);
    });
    it(`${language}: does not say live while the index is stale, and says live again when it answers`, () => {
      const stale = feedLabel({ mode: 'stream', problem: false, indexStale: true }, words);
      assert.notEqual(stale, live);
      assert.ok(!stale.includes(words.feedLive));
      assert.ok(stale.includes(words.feedIndexStale));
      assert.equal(feedLabel({ mode: 'stream', problem: false, indexStale: false }, words), live);
    });
  }
});
