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
              if (!echo.off) hear({ type: 'data', id, data: Buffer.from(String(m.data).replace('\r', '\r\n')) });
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
  const at = (/** @type {string} */ part) =>
    evaluate(`(() => {
      const r = document.querySelector('[data-testid="tm-screen"] ${part}').getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    })()`);
  const drag = async (/** @type {number} */ by) => {
    const thumb = await at('.scrollbar.vertical > .slider');
    const mouse = (/** @type {string} */ type, /** @type {number} */ y) =>
      page('Input.dispatchMouseEvent', { type, x: thumb.x, y, button: 'left', buttons: 1, clickCount: 1 });
    await mouse('mousePressed', thumb.y);
    await mouse('mouseMoved', thumb.y + by / 10);
    await mouse('mouseMoved', thumb.y + by);
    await mouse('mouseReleased', thumb.y + by);
  };
  await drag(4000);
  await until(`document.querySelector('.xterm-rows').textContent.includes('line ${LINES} ')`, 5000);
  const last = await evaluate(FIRST);
  await page('Input.dispatchMouseEvent', {
    type: 'mouseWheel',
    ...(await at('.xterm-screen')),
    deltaX: 0,
    deltaY: -300,
  });
  await until(`${FIRST} !== ${JSON.stringify(last)}`, 5000);
  await drag(-4000);
  await until(`${FIRST} === 'ready> line 1 of the talk'`, 5000);
  assert.deepEqual(await evaluate(SCROLLERS), one, `one bar after scrolling, ${where}`);
}

test('B-647: one scroll bar moves the conversation, also while another view types', { timeout: 180000 }, async () => {
  await withPage('en', async (on) => {
    const { page, evaluate, until, show, open, say, other, id } = on;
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
