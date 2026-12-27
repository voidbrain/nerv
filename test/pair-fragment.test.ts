import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pairingLink } from '../src/pairing-qr.ts';
import { pairLeft, takePairFragment } from '../web/src/pair-fragment.ts';

// F-130-T45: the pairing link opens the new page `/`, which shows the code and how to install the app. The code travels
// only after `#`, and the page takes it out of the address as soon as it has read it.
const fakeWindow = (hash: string, search = '') => {
  const calls: string[] = [];
  return {
    calls,
    location: { hash, pathname: '/', search },
    history: { replaceState: (_s: unknown, _t: string, url: string) => calls.push(url) },
  };
};

test('F-130-T45 join: the link a QR carries is read by the page it opens, and nothing stays in the address', () => {
  const until = 1_700_000_600_000;
  const link = new URL(pairingLink('https://base.tailnet-fixture.ts.net', 'ABCD-EFGH', until));
  assert.equal(link.pathname, '/');
  assert.equal(link.search, '');
  const win = fakeWindow(link.hash);
  assert.deepEqual(takePairFragment(win), { code: 'ABCD-EFGH', until });
  assert.deepEqual(win.calls, ['/'], 'the fragment is replaced at once, history included');
});

test('F-130-T45: other fragments and malformed ones are left alone', () => {
  for (const hash of [
    '',
    '#code=' + 'a'.repeat(32),
    '#pair=abcd-efgh&until=1',
    '#pair=ABCD-EFGH',
    '#pair=ABCD-EFGH&until=x',
  ]) {
    const win = fakeWindow(hash);
    assert.equal(takePairFragment(win), null, hash);
    assert.deepEqual(win.calls, [], hash);
  }
});

test('F-130-T45: the page says how long the code is still valid, or that it ran out', () => {
  const until = 1_000_000_000_000;
  assert.equal(pairLeft(until, until - 9 * 60_000 - 1), 10);
  assert.equal(pairLeft(until, until - 30_000), 1);
  assert.equal(pairLeft(until, until), 0);
  assert.equal(pairLeft(until, until + 1), 0);
});
