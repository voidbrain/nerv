// @ts-check
// B-647-T05: scrolling a terminal, in Chrome (run `npm run build` first) with a stand-in terminal host: there is one
// scroll bar and it moves the conversation, also while another view types in a larger size, on the Coding page, in its
// own window and on a phone. Invented text only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { WebSocket } from 'ws';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { Terminals } from '../src/terminals.ts';
import { AXE_SOURCE, axeRun, textContrast } from './fixtures/axe.mjs';
import { browser } from './fixtures/browser.mjs';

const LINES = 300;
const TEXT = Array.from({ length: LINES }, (_, i) => `line ${i + 1} of the talk\r\n`).join('');

/**
 * NERV with a stand-in shell that echoes what is typed, and one page of it.
 * @param {'en' | 'it'} language
 * @param {(on: any) => Promise<void>} work
 */
async function withPage(language, work) {
  const root = mkdtempSync(join(tmpdir(), 'nerv-scroll-web-'));
  const home = mkdtempSync(join(tmpdir(), 'nerv-scroll-home-'));
  cpSync(resolve('dist/web/browser'), root, { recursive: true });
  const store = new Store(':memory:', undefined, { home });
  /** @type {(e: import('../src/terminals.ts').HostEvent) => void} */
  let hear = () => {};
  /** @type {string[]} */
  const typed = [];
  /** Off while the program draws what was typed itself. */
  const echo = { off: false };
  const terminals = new Terminals({
    folders: () => [{ id: 'home', label: '~', path: home }],
    record: { open: async () => 'sortie', close: async () => {} },
    guard: (command) => command,
    env: { SHELL: '/bin/sh', PATH: '/usr/bin:/bin' },
    startHost: (heard) => {
      hear = heard;
      return {
        send: (m) => {
          if (m.type === 'endAll') return;
          const { id } = m;
          queueMicrotask(() => {
            if (m.type === 'open') {
              hear({ type: 'opened', id });
              hear({ type: 'data', id, data: Buffer.from('ready> ') });
            } else if (m.type === 'input') {
              typed.push(String(m.data));
              if (!echo.off) hear({ type: 'data', id, data: Buffer.from(String(m.data).replaceAll('\r', '\r\n')) });
            } else if (m.type === 'close') hear({ type: 'exit', id, code: 0 });
          });
        },
        stop: async () => hear({ type: 'gone' }),
      };
    },
  });
  const token = 'k'.repeat(32);
  const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome', terminals });
  await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
  const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
  const post = async (/** @type {string} */ path, /** @type {string} */ bearer, /** @type {unknown} */ body) =>
    (
      await fetch(origin + path, {
        method: 'POST',
        headers: { 'authorization': 'Bearer ' + bearer, 'content-type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
      })
    ).json();
  const code = async () => (await post('/api/session/codes', token, undefined)).code;
  /** @type {WebSocket[]} */
  const others = [];
  try {
    await browser(async (on) => {
      const { page, evaluate, until } = on;
      const id = async () => /** @type {string} */ ((await terminals.list()).terminals[0]?.id);
      await work({
        ...on,
        id,
        typed,
        echo,
        /** Shows a page of NERV, signed in. */
        show: async (/** @type {string} */ path) => {
          await page('Page.navigate', { url: 'about:blank' });
          await page('Page.navigate', { url: `${origin}${path}#code=${await code()}` });
        },
        open: async () => {
          await until(`!!document.querySelector('[data-testid="tm-open"]')`, 30000);
          await evaluate(`document.querySelector('[data-testid="tm-open"] button').click()`);
          await until(`document.querySelector('.xterm-rows')?.textContent.includes('ready>')`, 30000);
          await until(`!!document.activeElement?.closest('[data-testid="tm-screen"]')`, 10000);
        },
        say: async (/** @type {string} */ text) => hear({ type: 'data', id: await id(), data: Buffer.from(text) }),
        /** Another view takes the typing, in its own size. */
        other: async (/** @type {number} */ cols, /** @type {number} */ rows) => {
          const { token: session } = await post('/api/session/exchange', '', { code: await code() });
          const { ticket } = await post(`/api/terminals/${await id()}/ticket`, session, undefined);
          const ws = new WebSocket(`${origin.replace('http', 'ws')}/terminal?ticket=${ticket}`, {
            headers: { origin },
          });
          others.push(ws);
          await new Promise((done) => ws.once('open', done));
          ws.send('{"take":true}');
          ws.send(JSON.stringify({ cols, rows }));
          await until(
            `!!document.querySelector('[data-testid="tm-take"]') && document.querySelectorAll('.xterm-rows > div').length === ${rows}`,
            10000,
          );
          await new Promise((done) => setTimeout(done, 300));
        },
      });
      assert.deepEqual(on.errors, []);
    });
  } finally {
    for (const ws of others) ws.terminate();
    await terminals.stop();
    await new Promise((done) => {
      server.close(() => done(undefined));
      server.closeAllConnections();
    });
    store.close();
    rmSync(root, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  }
}

/**
 * What can scroll by itself in and around the terminal, the emulator's own area and the page (on a phone) aside; and
 * the boxes around the emulator's bar that cut it off.
 */
const SCROLLERS = `(() => {
  const terminal = document.querySelector('[data-testid="tm-screen"]');
  const around = [];
  // What is fixed on the page does not move with, and is not cut by, what is around it.
  for (let e = terminal; e && e !== document.body; e = getComputedStyle(e).position === 'fixed' ? null : e.parentElement) around.push(e);
  const bar = terminal.querySelector('.scrollbar.vertical').getBoundingClientRect();
  const moves = (e) => {
    const { overflowX, overflowY } = getComputedStyle(e);
    const can = (v) => v === 'auto' || v === 'scroll';
    return (can(overflowY) && e.scrollHeight > e.clientHeight + 1) || (can(overflowX) && e.scrollWidth > e.clientWidth + 1);
  };
  return {
    others: [...around, ...terminal.querySelectorAll('*')].filter(moves).map((e) => e.localName + '.' + e.className),
    bar: around
      .filter((e) => {
        const box = e.getBoundingClientRect();
        const cuts = getComputedStyle(e).overflow !== 'visible';
        return cuts && (bar.right > box.right + 1 || bar.bottom > box.bottom + 1 || bar.top < box.top - 1);
      })
      .map((e) => e.localName + '.' + e.className),
  };
})()`;
/** What lies on the bar, looked at every 8 px along it: the round chat button once covered its handle. */
const OVER = `(() => {
  const bar = document.querySelector('[data-testid="tm-screen"] .scrollbar.vertical');
  const r = bar.getBoundingClientRect();
  const over = new Set();
  for (let y = Math.max(r.top, 0) + 4; y < Math.min(r.bottom, innerHeight); y += 8) {
    const top = document.elementsFromPoint(r.x + r.width / 2, y).find((e) => !e.closest('[data-testid="tm-screen"]') || bar.contains(e));
    // The window's own edge, 6 px to resize it, may end the bar.
    if (top && !bar.contains(top) && !top.contains(bar) && !top.matches('.bx-wl-handle')) over.add(top.localName + '.' + top.className);
  }
  return [...over];
})()`;
const FIRST = `document.querySelector('.xterm-rows > div').textContent.trim()`;

/** The wheel over the terminal and a drag of its bar both go through the conversation. */
async function scrolls(/** @type {any} */ { page, evaluate, until }, /** @type {string} */ where) {
  // It fades in, and takes its place a moment after the window changed.
  const one = { others: [], bar: [] };
  await until(
    `getComputedStyle(document.querySelector('[data-testid="tm-screen"] .scrollbar.vertical')).opacity === '1' &&
      JSON.stringify(${SCROLLERS}) === ${JSON.stringify(JSON.stringify(one))}`,
    3000,
  ).catch(() => {});
  assert.deepEqual(await evaluate(SCROLLERS), one, `one bar, ${where}`);
  assert.deepEqual(await evaluate(OVER), [], `nothing lies on the bar, ${where}`);
  const at = (/** @type {string} */ part) =>
    evaluate(`(() => {
      const r = document.querySelector('[data-testid="tm-screen"] ${part}').getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    })()`);
  // The bar moves on for a moment: it is still once so many drawn frames left it where it was. Time alone does not say so,
  // since a busy machine may draw nothing for a while.
  const still = (/** @type {number} */ frames) =>
    evaluate(`new Promise((done) => {
      const y = () => document.querySelector('[data-testid="tm-screen"] .scrollbar.vertical > .slider').getBoundingClientRect().y;
      let last = y(), same = 0;
      const frame = () => {
        const now = y();
        same = now === last ? same + 1 : 0;
        last = now;
        if (same < ${frames}) requestAnimationFrame(frame);
        else done();
      };
      requestAnimationFrame(frame);
    })`);
  const drag = async (/** @type {number} */ by) => {
    // The bar fades away soon after the wheel and cannot be taken then: as a hand does, go over it first.
    await page('Input.dispatchMouseEvent', { type: 'mouseMoved', ...(await at('.scrollbar.vertical > .slider')) });
    await until(
      `getComputedStyle(document.querySelector('[data-testid="tm-screen"] .scrollbar.vertical')).opacity === '1'`,
      5000,
    );
    const thumb = await at('.scrollbar.vertical > .slider');
    const mouse = (/** @type {string} */ type, /** @type {number} */ y) =>
      page('Input.dispatchMouseEvent', { type, x: thumb.x, y, button: 'left', buttons: 1, clickCount: 1 });
    await mouse('mousePressed', thumb.y);
    // In steps, a drawn frame between them, and inside the page: Chrome drops a jump, and what lies at the edge or past it.
    const end = Math.min(Math.max(thumb.y + by, 8), (await evaluate('innerHeight')) - 8);
    for (let step = 1; step <= 6; step++) {
      await mouse('mouseMoved', thumb.y + ((end - thumb.y) * step) / 6);
      await evaluate('new Promise((done) => requestAnimationFrame(() => done()))');
    }
    await mouse('mouseReleased', end);
  };
  /**
   * Takes the bar until the page shows what it goes to; a hand that slipped takes it again. While another view
   * types the terminal is drawn smaller and the bar follows the hand only at that scale (B-647-T09), so it takes several
   * pulls. A dead bar never gets there.
   */
  const dragUntil = async (/** @type {number} */ by, /** @type {string} */ there) => {
    for (let k = 0; k < 8; k++) {
      await drag(by);
      await still(5);
      if (await evaluate(there)) return;
    }
  };
  const atEnd = `document.querySelector('.xterm-rows').textContent.includes('line ${LINES} ')`;
  await dragUntil(4000, atEnd);
  assert.ok(await evaluate(atEnd), `the bar goes to the last line, ${where}`);
  const last = await evaluate(FIRST);
  await page('Input.dispatchMouseEvent', {
    type: 'mouseWheel',
    ...(await at('.xterm-screen')),
    deltaX: 0,
    deltaY: -300,
  });
  await until(`${FIRST} !== ${JSON.stringify(last)}`, 5000);
  await still(15); // the wheel's movement ends slowly
  await dragUntil(-4000, `${FIRST} === 'ready> line 1 of the talk'`);
  assert.equal(await evaluate(FIRST), 'ready> line 1 of the talk', `the bar goes to the first line, ${where}`);
  assert.deepEqual(await evaluate(SCROLLERS), one, `one bar after scrolling, ${where}`);
}

test('B-647: one scroll bar moves the conversation, also while another view types', { timeout: 180000 }, async () => {
  await withPage('en', async (on) => {
    const { page, evaluate, until, show, open, say, other, id } = on;
    // As low as a laptop's window: the handle ends beside the round chat button.
    await page('Emulation.setDeviceMetricsOverride', { width: 1440, height: 860, deviceScaleFactor: 1, mobile: false });
    await show('/coding');
    await open();
    await say(TEXT);
    await until(`document.querySelector('.xterm-rows').textContent.includes('line ${LINES} ')`, 10000);
    await scrolls(on, 'this page types');

    // Larger than the window both ways: before, the box around the emulator got a bar of its own.
    await other(260, 90);
    await scrolls(on, 'another view types');
    // Its own place again, as large as before.
    await evaluate(`document.querySelector('[data-testid="tm-take"] button').click()`);
    await until(`!document.querySelector('[data-testid="tm-watch"]')`, 10000);
    await until(`document.querySelectorAll('.xterm-rows > div').length < 90`, 10000);
    await until(
      `document.querySelector('[data-testid="tm-screen"]').getBoundingClientRect().width >
        document.querySelector('nerv-terminal-window').getBoundingClientRect().width - 4`,
      5000,
    );
    await scrolls(on, 'this page types again');

    await show(`/coding?window=${await id()}`);
    await until(`document.querySelector('.xterm-rows')?.textContent.includes('line ${LINES} ')`, 30000);
    await scrolls(on, 'its own window');
    await other(260, 90);
    await scrolls(on, 'its own window, another view types');

    for (const [width, height, where] of [
      [800, 420, 'a small panel'],
      [390, 844, 'a phone'],
    ]) {
      await page('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
      await show('/coding');
      await until(`document.querySelector('.xterm-rows')?.textContent.includes('line ${LINES} ')`, 30000);
      const inView = () =>
        evaluate(`document.querySelector('nerv-terminal-window').scrollIntoView({ block: 'center' })`);
      await inView();
      await other(260, 90);
      await inView();
      await scrolls(on, `${where}, another view types`);
    }
  });
});

const WORDS = {
  en: {
    previous: 'My previous question (Alt+Shift+↑)',
    next: 'My next question (Alt+Shift+↓)',
    none: 'None of your questions is marked: only those sent since this page was opened are.',
    first: 'No question of yours before this one.',
    last: 'No question of yours after this one.',
    off: 'This program keeps its history itself. In Claude Code: the wheel scrolls; Ctrl+O, then { or }, goes to your questions.',
  },
  it: {
    previous: 'La mia domanda precedente (Alt+Maiusc+↑)',
    next: 'La mia domanda successiva (Alt+Maiusc+↓)',
    none: 'Nessuna tua domanda è segnata: lo sono quelle inviate da quando questa pagina è aperta.',
    first: 'Nessuna tua domanda prima di questa.',
    last: 'Nessuna tua domanda dopo questa.',
    off: 'Questo programma tiene da sé la sua storia. In Claude Code: la rotella scorre; Ctrl+O, poi { o }, va alle tue domande.',
  },
};

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`B-647: arrows and keys go between the owner's questions (${language})`, { timeout: 180000 }, async () => {
    await withPage(language, async (on) => {
      const { page, evaluate, until, show, open, say, typed } = on;
      const words = WORDS[language];
      const key = async (/** @type {string} */ name, /** @type {number} */ code, more = {}) => {
        for (const type of ['keyDown', 'keyUp'])
          await page('Input.dispatchKeyEvent', { type, key: name, code: name, windowsVirtualKeyCode: code, ...more });
      };
      const letters = async (/** @type {string} */ text) => {
        for (const letter of text) await page('Input.dispatchKeyEvent', { type: 'keyDown', key: letter, text: letter });
      };
      const enter = () => key('Enter', 13, { text: '\r' });
      const arrow = (/** @type {'Up' | 'Down'} */ way) =>
        key('Arrow' + way, way === 'Up' ? 38 : 40, { modifiers: 1 | 8 });
      const button = (/** @type {string} */ id) => `document.querySelector('[data-testid="${id}"] button')`;
      const click = async (/** @type {string} */ id) => {
        const at = await evaluate(`(() => {
          const r = ${button(id)}.getBoundingClientRect();
          return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
        })()`);
        for (const type of ['mousePressed', 'mouseReleased'])
          await page('Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount: 1 });
      };
      const said = `document.querySelector('[data-testid="tm-asked"]').textContent.trim()`;
      const name = (/** @type {string} */ id) => `${button(id)}.getAttribute('aria-label')`;
      const shows = (/** @type {string} */ text) =>
        until(`document.querySelector('.xterm-rows').textContent.includes(${JSON.stringify(text)})`, 10000);
      const answer = async (/** @type {string} */ word) => {
        await say(Array.from({ length: 80 }, (_, i) => `${word} answer ${i + 1}\r\n`).join('') + '> ');
        await shows(`${word} answer 80`);
      };
      const top = (/** @type {string} */ text) => until(`${FIRST} === ${JSON.stringify(text)}`, 5000);

      await show('/coding');
      await open();
      assert.deepEqual(
        [await evaluate(name('tm-previous')), await evaluate(name('tm-next'))],
        [words.previous, words.next],
      );
      await click('tm-previous');
      await until(`${said} === ${JSON.stringify(words.none)}`, 5000);

      for (const word of ['first', 'second']) {
        await letters(`${word} question`);
        await shows(`> ${word} question`);
        await enter();
        await answer(word);
      }
      // A program with a field of its own, as Claude Code draws it: the cursor stands in the field, the line goes above.
      const edge = '-'.repeat(20);
      await say(`\r\x1b[K\r\n${edge}\r\n> \r\n${edge}\r\n  hints\x1b[2A\r\x1b[2C`);
      await letters('third');
      await shows('> third');
      on.echo.off = true;
      await enter();
      for (let i = 0; i < 100 && typed.at(-1) !== '\r'; i++) await new Promise((done) => setTimeout(done, 50));
      await say('\x1b[3B\r\x1b[4A\x1b[48;5;236m> third question\x1b[49m\x1b[K\r\n\x1b[J\r\n');
      on.echo.off = false;
      await answer('third');

      const sent = typed.length;
      await arrow('Up');
      await top('> third question');
      await click('tm-previous');
      await top('> second question');
      assert.equal(
        await evaluate(`!!document.activeElement?.closest('[data-testid="tm-screen"]')`),
        true,
        'a press with the mouse leaves the typing in the terminal',
      );
      await arrow('Up');
      await top('ready> first question');
      await arrow('Up');
      await until(`${said} === ${JSON.stringify(words.first)}`, 5000);
      await click('tm-next');
      await top('> second question');
      assert.equal(await evaluate(said), '');
      await arrow('Down');
      await top('> third question');
      await arrow('Down');
      await until(`${said} === ${JSON.stringify(words.last)}`, 5000);
      assert.equal(typed.length, sent, 'the program got none of these keys');

      await evaluate(AXE_SOURCE);
      const measured = { '.asked': 'under the transparent frame of its window; measured with textContrast below' };
      assert.deepEqual(await evaluate(axeRun('.asked', measured)), { violations: [], undecided: [] }, 'axe');
      assert.deepEqual(await evaluate(textContrast('.asked')), [], 'contrast');

      // A program that draws the whole screen: off, with the way in Claude Code, and the keys are the program's.
      await say('\x1b[?1049h\x1b[Hthe whole screen');
      await until(`${name('tm-previous')} === ${JSON.stringify(words.off)}`, 5000);
      assert.equal(await evaluate(name('tm-next')), words.off);
      await arrow('Up');
      for (let i = 0; i < 100 && typed.length === sent; i++) await new Promise((done) => setTimeout(done, 50));
      assert.equal(typed.at(-1), '\x1b[1;4A');
      // The wheel is the program's too, once it asked for the mouse: Claude Code scrolls its history with it.
      await say('\x1b[?1000h\x1b[?1006h');
      await until(`!!document.querySelector('.xterm.enable-mouse-events')`, 5000);
      const over = await evaluate(`(() => {
        const r = document.querySelector('.xterm-screen').getBoundingClientRect();
        return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
      })()`);
      await page('Input.dispatchMouseEvent', { type: 'mouseWheel', ...over, deltaX: 0, deltaY: -120 });
      for (let i = 0; i < 100 && !typed.at(-1).startsWith('\x1b[<64;'); i++)
        await new Promise((done) => setTimeout(done, 50));
      assert.equal(typed.at(-1).slice(0, 6), '\x1b[<64;', 'the program gets the wheel');
      await say('\x1b[?1006l\x1b[?1000l\x1b[?1049l');
      await until(`${name('tm-previous')} === ${JSON.stringify(words.previous)}`, 5000);

      await page('Emulation.setDeviceMetricsOverride', {
        width: 390,
        height: 844,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await until(`${button('tm-previous')}?.getBoundingClientRect().right <= 390`, 5000);
      assert.equal(await evaluate('document.documentElement.scrollWidth <= innerWidth'), true, 'no sideways scroll');
    });
  });
}
