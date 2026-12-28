// @ts-check
// F-130-T33, F-130-T34: Home's test service: the production build (run `npm run build` first) served by makeServer over
// an in-memory store, and the page's sign-in. Neutral invented data.
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { makeServer } from '../../src/server.ts';
import { Store } from '../../src/store.ts';

/**
 * @param {(home: { store: any, home: string, origin: string, api: (path: string, init?: RequestInit) => Promise<any>, code: () => Promise<string> }) => Promise<void>} work
 * @param {'en' | 'it'} [language]
 */
export async function homeService(work, language = 'en') {
  const root = mkdtempSync(join(tmpdir(), 'nerv-home-web-'));
  const home = mkdtempSync(join(tmpdir(), 'nerv-home-data-'));
  cpSync(resolve('dist/web/browser'), root, { recursive: true });
  const store = /** @type {any} */ (new Store(':memory:', undefined, { home }));
  // The saved language is the one the status then says, as in the real service.
  let saved = { language };
  store.languageSettings = async () => saved;
  store.setLanguage = async (/** @type {'en' | 'it'} */ l) => (saved = { language: l });
  const token = 'h'.repeat(32);
  const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome', printHome: home, printChoices: () => store.printChoices?.() });
  await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
  const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
  const api = async (/** @type {string} */ path, /** @type {RequestInit} */ init = {}) =>
    (
      await fetch(origin + '/api/' + path, {
        ...init,
        headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      })
    ).json();
  try {
    await work({ store, home, origin, api, code: async () => (await api('session/codes', { method: 'POST' })).code });
  } finally {
    await new Promise((done) => {
      server.close(() => done(undefined));
      server.closeAllConnections();
    });
    store.close();
    for (const d of [root, home]) rmSync(d, { recursive: true, force: true });
  }
}

/** Expressions for the page. */
export const card = (/** @type {string} */ name) => `document.querySelector('nerv-home ${name}')`;
export const press = (/** @type {string} */ selector) =>
  `(() => { const e = document.querySelector('nerv-home ${selector}'); (e.matches('button') ? e : e.querySelector('button')).click(); })()`;
/** What the chat shows, a line each: "you: …". */
export const SAID = `[...document.querySelectorAll('nerv-home-chat bx-message')].map((m) => m.dataset.who + ': ' + m.textContent.replace(/\\s+/g, ' ').trim())`;

/** The cards that cut off what is in them, or scroll inside; asked again with wider letters, as another system has. */
export const TOO_SMALL = `(() => {
  const small = (letters) => [...document.querySelectorAll('nerv-home .bx-card, nerv-home .bx-card-body, nerv-home .talk')]
    .filter((e) => e.scrollHeight > e.clientHeight)
    .map((e) => e.closest('bx-card').parentElement.tagName + ' ' + e.className + letters + ': ' + e.scrollHeight + ' in ' + e.clientHeight);
  const wide = document.head.appendChild(document.createElement('style'));
  const found = small('');
  wide.textContent = 'nerv-home * { font-family: Verdana, sans-serif !important; letter-spacing: 0.6px !important; }';
  found.push(...small(' with wide letters'));
  wide.remove();
  return found;
})()`;

const KEYS = {
  Enter: { code: 'Enter', text: '\r', vk: 13 },
  ' ': { code: 'Space', text: ' ', vk: 32 },
  ArrowRight: { code: 'ArrowRight', text: '', vk: 39 },
};
/**
 * Holds a key down on what has the focus, repeating as a keyboard does, and lets it go.
 * @param {(method: string, params?: object) => Promise<any>} page
 * @param {'Enter' | ' ' | 'ArrowRight'} key
 * @param {number} ms
 * @param {() => Promise<void>} [stillDown]
 */
export async function hold(page, key, ms, stillDown) {
  const { code, text, vk } = KEYS[key];
  const event = { key, code, windowsVirtualKeyCode: vk };
  const end = performance.now() + ms;
  for (let autoRepeat = false; performance.now() < end; autoRepeat = true) {
    await page('Input.dispatchKeyEvent', { type: 'keyDown', ...event, text, autoRepeat });
    await new Promise((done) => setTimeout(done, 40));
  }
  await stillDown?.();
  await page('Input.dispatchKeyEvent', { type: 'keyUp', ...event });
}
