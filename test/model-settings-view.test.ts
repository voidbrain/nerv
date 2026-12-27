import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FirstTokenSeries } from '../src/first-token.ts';
import { DEFAULT_KEEP_ALIVE, validKeepAlive } from '../src/model.ts';
import { planModels } from '../src/model-setup.ts';
import {
  DEFAULT_KEEP_LOADED,
  KEEP_LOADED_CHOICES,
  firstReplyRows,
  keepLoadedChange,
  keepLoadedValue,
} from '../src/model-settings-view.ts';

const local = { baseUrl: 'http://127.0.0.1:11434/v1', model: 'aurora:12b' };

test('F-130-T40: every Keep loaded choice from 15 minutes to 24 hours, then Always, is one the service accepts', () => {
  assert.equal(KEEP_LOADED_CHOICES[0], '15m');
  assert.equal(KEEP_LOADED_CHOICES.at(-2), '24h');
  assert.equal(KEEP_LOADED_CHOICES.at(-1), 'always');
  for (const choice of KEEP_LOADED_CHOICES.slice(0, -1)) assert.ok(validKeepAlive(choice), choice);
  assert.equal(DEFAULT_KEEP_LOADED, DEFAULT_KEEP_ALIVE);
});

test('F-130-T40: the panel reads the saved setting and writes a change the service applies', () => {
  assert.equal(keepLoadedValue(undefined), DEFAULT_KEEP_ALIVE);
  assert.equal(keepLoadedValue(local), DEFAULT_KEEP_ALIVE);
  assert.equal(keepLoadedValue({ ...local, keepAlive: '2h' }), '2h');
  assert.equal(keepLoadedValue({ ...local, keepAlive: '2h', alwaysLoaded: true }), 'always');

  const always = planModels({ local }, { warm: keepLoadedChange('always') });
  assert.equal(always.local?.alwaysLoaded, true);
  assert.equal(keepLoadedValue(always.local), 'always');

  const back = planModels(always, { warm: keepLoadedChange('4h') });
  assert.equal(back.local?.keepAlive, '4h');
  assert.equal(back.local?.alwaysLoaded, undefined);
  assert.equal(keepLoadedValue(back.local), '4h');
});

test('F-130-T40: first reply rows come from the doctor summary, cold and warm, and are empty without data', () => {
  assert.deepEqual(firstReplyRows('no data yet'), []);
  assert.deepEqual(firstReplyRows(undefined), []);
  const series = new FirstTokenSeries();
  series.record('aurora:12b', false, 4200);
  series.record('aurora:12b', true, 310);
  series.record('aurora:12b', true, 330);
  assert.deepEqual(firstReplyRows(series.summary()), [
    { model: 'aurora:12b', coldMs: 4200, coldSamples: 1, warmMs: 320, warmSamples: 2 },
  ]);
});
