// @ts-check
// B-417: the Battery tab's model usage pager (web/public/dashboard/live.js). The 3-second refresh reloads the shown
// page; an owner's "Older calls" or "Newer calls" click while that reload was in flight was dropped, so #budget-sub kept
// the old page's count (the browser acceptance timed out waiting for it under load).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync('web/public/dashboard/live.js', 'utf8');
const start = source.indexOf('  async function loadUsage(');
const end = source.indexOf('  document.addEventListener("change"', start);
assert.ok(start > 0 && end > start, 'the usage pager sits between loadUsage and the change listener in live.js');

const pager = () => {
  /** @type {{ path: string, resolve: (page: unknown) => void }[]} */
  const calls = [];
  const api = (/** @type {string} */ path) => new Promise((resolve) => calls.push({ path, resolve }));
  /** @type {(event: unknown) => Promise<void>} */
  let click = async () => {};
  let rendered = 0;
  const document = {
    addEventListener: (/** @type {string} */ type, /** @type {any} */ listener) => {
      if (type === 'click') click = listener;
    },
    querySelector: () => null,
  };
  const body =
    'let token = "t"; let usageBefore = null, usageBack = [], usageBusy = false, usageNext = null, usagePage = null, usageError = false;\n' +
    source.slice(start, end) +
    '\nreturn { loadUsage, shown: () => usagePage };';
  const usage = new Function('api', 'document', 'renderBudget', 'forgetSession', 'signIn', 'ended', body)(
    api,
    document,
    () => rendered++,
    () => {},
    () => {},
    () => {},
  );
  const press = (/** @type {string} */ direction) =>
    click({ target: { closest: () => ({ dataset: { usagePage: direction }, blur() {} }) } });
  return { calls, usage, press, rendered: () => rendered };
};
const page = (/** @type {number} */ n, /** @type {number | null} */ next) => ({
  items: Array.from({ length: n }, (_, i) => ({ id: 'u' + i })),
  next,
});
const settle = () => new Promise((done) => setImmediate(done));

test('B-417: a page click during a background refresh waits for it, then moves; it is never dropped', async () => {
  const p = pager();
  const first = p.usage.loadUsage();
  p.calls[0].resolve(page(5, 100));
  assert.equal(await first, true);

  const refresh = p.usage.loadUsage(); // the 3-second poll, still in flight
  assert.equal(p.calls.length, 2);
  const clicked = p.press('older');
  await settle();
  p.calls[1].resolve(page(5, 100));
  await refresh;
  await settle();
  assert.equal(p.calls.length, 3, 'the click loads the older page once the refresh is done');
  assert.equal(p.calls[2].path, 'model-usage?limit=5&before=100');
  p.calls[2].resolve(page(2, null));
  await clicked;
  assert.equal(p.usage.shown().items.length, 2);
  assert.ok(p.rendered() >= 1, 'the pager is redrawn after the move');

  const back = p.press('newer');
  await settle();
  assert.equal(p.calls[3].path, 'model-usage?limit=5');
  p.calls[3].resolve(page(5, 100));
  await back;
  assert.equal(p.usage.shown().items.length, 5);
});
