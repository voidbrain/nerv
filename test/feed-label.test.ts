// B-429-T01: while the Workshop shows the index from the service's last good copy (F-196-T02), the header must not say
// "Connected · live": it says the index is out of date; when the index answers again it reads live again.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { feedLabel } from '../src/feed-label.ts';
import { messages } from '../web/src/i18n.ts';

for (const language of ['en', 'it'] as const) {
  describe(`header feed label (${language})`, () => {
    const t = messages[language];
    const base = { signedIn: true, mode: 'stream', problem: false, stale: false } as const;

    it('reads live while the index is fresh', () => {
      assert.equal(feedLabel(t, base), `${t.feedConnected} · ${t.feedLive}`);
    });

    it('does not say live while the index is stale, and says why', () => {
      const label = feedLabel(t, { ...base, stale: true });
      assert.ok(!label.includes(t.feedLive), label);
      assert.equal(label, `${t.feedConnected} · ${t.feedStale}`);
    });

    it('reads live again when the index answers again', () => {
      assert.equal(feedLabel(t, { ...base, stale: false }), `${t.feedConnected} · ${t.feedLive}`);
    });

    it('keeps offline and signed-out wording', () => {
      assert.equal(feedLabel(t, { ...base, problem: true, stale: true }), `${t.feedOffline} · ${t.feedLive}`);
      assert.equal(feedLabel(t, { ...base, signedIn: false }), t.notSignedIn);
    });
  });
}
