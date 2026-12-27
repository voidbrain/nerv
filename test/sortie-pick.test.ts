// F-130-T49: which sortie the full dashboard shows when the owner has picked none, as the old page's poll did
// (live.js: owner 2026-11-05, by default the dashboard shows the real state). Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { followSent, settlePick, startPick, type PickRow } from '../src/sortie-pick.ts';
import { messages } from '../web/src/i18n.ts';

test('F-130-T49: the Moving here card no longer says editing reminders or loaded models are on the old page', () => {
  for (const lang of ['it', 'en'] as const) {
    assert.doesNotMatch(messages[lang].moveDetails, /remind|promemoria|model/i, lang);
  }
});

const row = (realId: string, status: PickRow['status']): PickRow => ({ realId, status });

test('F-130-T49: nothing picked, a running sortie is picked by itself, quietly', () => {
  const s = settlePick(startPick(), [row('a', 'done'), row('b', 'active')]);
  assert.equal(s.picked, 'b');
  assert.equal(s.quiet, true);
});

test('F-130-T49: a waiting sortie is not picked by itself', () => {
  assert.equal(settlePick(startPick(), [row('a', 'waiting')]).picked, null);
});

test('F-130-T49: a sortie picked by itself is let go when it ends', () => {
  const on = settlePick(startPick(), [row('b', 'active')]);
  const off = settlePick(on, [row('b', 'done')]);
  assert.equal(off.picked, null);
  assert.equal(settlePick(off, [row('b', 'done')]).picked, null);
});

test('F-130-T49: a sortie the owner picked stays when it ends, and when another runs', () => {
  const clicked = { ...startPick(), picked: 'a' };
  const s = settlePick(clicked, [row('a', 'done'), row('b', 'active')]);
  assert.equal(s.picked, 'a');
  assert.equal(s.quiet, false);
  assert.equal(settlePick(s, [row('a', 'done')]).picked, 'a');
});

test('F-130-T49: a pick by itself gives way to the owner picking another', () => {
  const on = settlePick(startPick(), [row('b', 'active')]);
  const s = settlePick({ ...on, picked: 'a' }, [row('a', 'done'), row('b', 'active')]);
  assert.equal(s.picked, 'a');
  assert.equal(s.quiet, false);
  assert.equal(settlePick(s, [row('a', 'done')]).picked, 'a');
});

test('F-130-T49: after the owner lets one go, nothing is picked by itself until a request is sent', () => {
  const on = settlePick(startPick(), [row('b', 'active')]);
  const let_go = settlePick({ ...on, picked: null }, [row('b', 'active')]);
  assert.equal(let_go.picked, null);
  assert.equal(settlePick(let_go, [row('b', 'active'), row('c', 'active')]).picked, null);
  const sent = followSent(let_go, 'd');
  assert.deepEqual([sent.picked, sent.quiet], ['d', true]);
  // the request just sent stays, even as it is not running yet, and other running sorties do not take its place
  assert.equal(settlePick(sent, [row('b', 'active')]).picked, 'd');
});
