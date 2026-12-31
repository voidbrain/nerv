// @ts-check
// F-276-T05: opens plan.html in Chrome, tries its controls by mouse, touch and keyboard, runs axe, and writes the two
// pictures beside it: node docs/design/F-276/check.mjs (needs Chrome or CHROME_BIN).
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { browser } from '../../../test/fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from '../../../test/fixtures/axe.mjs';

const URL_ = new URL('plan.html', import.meta.url).href;
const SAY = encodeURIComponent('add 3 claude agents, 2 api claude, from now to tomorrow morning');

await browser(async ({ page, evaluate, until, errors }) => {
  const open = async (width, query) => {
    const phone = width < 900;
    await page('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: phone });
    await page('Emulation.setTouchEmulationEnabled', { enabled: phone });
    await page('Page.navigate', { url: `${URL_}?${query}` });
    await until(`location.search === ${JSON.stringify('?' + query)} && !!document.querySelector('#save b')`);
    await evaluate(AXE_SOURCE);
  };
  const text = (q) => evaluate(`document.querySelector(${JSON.stringify(q)}).textContent`);
  /** The middle of an element, scrolled into view. */
  const at = (q) =>
    evaluate(
      `(() => { const e = [...document.querySelectorAll(${JSON.stringify(q)})].find((e) => e.offsetParent); e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`,
    );
  const mouse = (type, p) =>
    page('Input.dispatchMouseEvent', { type, ...p, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
  const click = async (q) => {
    const p = await at(q);
    await mouse('mousePressed', p);
    await mouse('mouseReleased', p);
  };
  const drag = async (q, dx, dy = 0) => {
    const p = await at(q);
    await mouse('mousePressed', p);
    for (const part of [0.3, 0.7, 1]) await mouse('mouseMoved', { x: p.x + dx * part, y: p.y + dy * part });
    await mouse('mouseReleased', { x: p.x + dx, y: p.y + dy });
  };
  const tap = async (q) => {
    const p = await at(q);
    await page('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [p] });
    await page('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };
  const key = async (name, modifiers = 0) => {
    for (const type of ['keyDown', 'keyUp']) await page('Input.dispatchKeyEvent', { type, key: name, code: name, modifiers });
  };

  for (const width of [1440, 390])
    for (const look of ['theme=simple&mode=dark', 'theme=simple&mode=light', 'theme=eva&mode=dark', 'theme=eva&mode=light']) {
      await open(width, `${look}&say=${SAY}`);
      const name = `${width} ${look}`;
      assert.ok(await evaluate('document.documentElement.scrollWidth <= innerWidth'), `${name}: the page scrolls sideways`);
      assert.deepEqual(await evaluate(axeRun()), { violations: [], undecided: [] }, name);
      if (look === 'theme=simple&mode=dark') {
        const { cssContentSize } = await page('Page.getLayoutMetrics');
        const shot = await page('Page.captureScreenshot', { captureBeyondViewport: true, clip: { ...cssContentSize, scale: 1 } });
        writeFileSync(new URL(`plan-${width}.png`, import.meta.url), Buffer.from(shot.data, 'base64'));
      }
      await click('#price');
      assert.deepEqual(await evaluate(axeRun()), { violations: [], undecided: [] }, `${name}, a block open`);
    }

  await open(1440, 'theme=simple');
  const Q2 = '.b[data-key="q2:block:0"]';
  await click(Q2);
  assert.equal(await evaluate('!!document.querySelector(".ed")'), true, 'a press opens the block');
  await click('[data-do=close]');
  await drag(Q2, 60);
  assert.match(await text('#read'), /^Queue 2: from \d\d:\d\d tomorrow, 3 steps/);
  assert.equal(await evaluate('!!document.querySelector(".ed")'), false, 'a drag does not open the block');
  const dragged = await text('#read');
  await key('ArrowRight');
  assert.notEqual(await text('#read'), dragged, 'the arrow moves the block');
  await key('ArrowRight', 8);
  assert.match(await text('#read'), /4 steps/, 'Shift and the arrow change its end');
  const track = await at('#lanes .track'), chip = await at('[data-acc=gem]');
  await drag('[data-acc=gem]', track.x - chip.x, track.y - chip.y);
  assert.match(await text('#read'), /^New Gemini 1: \d\d:\d\d/);
  await click('#ok');
  assert.match(await text('#save'), /^Saved/);

  await open(390, 'theme=simple');
  await tap('[data-acc=api]');
  assert.match(await text('.ed .err'), /set a price limit/);
  await tap('[data-do=later]');
  assert.match(await text('#read'), /^New Claude API 1: 14:45/);
  await tap('#undo');
  assert.match(await text('#save'), /^Discarded/);
  assert.deepEqual(errors, []);
});
console.log('plan.html: every check passed; plan-1440.png and plan-390.png written');
