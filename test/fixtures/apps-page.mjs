// @ts-check
// The Apps page in Chrome with invented apps: its service and the ways to its cards, for the suites that open it.
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { makeServer } from '../../src/server.ts';
import { Store } from '../../src/store.ts';

export const NO_FINDINGS = { violations: [], undecided: [] };
export const card = (id) => `document.querySelector('[data-app="${id}"]')`;
export const text = (selector) =>
  `(document.querySelector(${JSON.stringify(selector)})?.textContent ?? '').replace(/\\s+/g, ' ').trim()`;
export const button = (id, act) => `${card(id)}?.querySelector('[data-act="${act}"] button')`;

/** NERV with the built page and `apps` behind /api/apps. */
export async function nerv(t, apps, language = 'en') {
  const root = mkdtempSync(join(tmpdir(), 'nerv-apps-page-web-'));
  const home = mkdtempSync(join(tmpdir(), 'nerv-apps-page-home-'));
  cpSync(resolve('dist/web/browser'), root, { recursive: true });
  const store = new Store(':memory:', undefined, { home });
  const token = 'k'.repeat(32);
  const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome', apps });
  await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
  t.after(async () => {
    await new Promise((done) => {
      server.close(() => done(undefined));
      server.closeAllConnections();
    });
    store.close();
    for (const d of [root, home]) rmSync(d, { recursive: true, force: true });
  });
  const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
  /** The page's address with a sign-in code of its own. */
  const link = async (at = origin) => {
    const headers = { authorization: 'Bearer ' + token };
    const { code } = await (await fetch(origin + '/api/session/codes', { method: 'POST', headers })).json();
    return `${at}/apps#code=${code}`;
  };
  const open = async (page, at = origin) => {
    const url = await link(at);
    await page('Page.navigate', { url: 'about:blank' });
    await page('Page.navigate', { url });
  };
  return { origin, open, link };
}
export const size = (page, width) =>
  page('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: width < 641 });
/** A click as a person's: only then may a page open a tab. */
export const tap = (page, expression) => page('Runtime.evaluate', { expression: `${expression}.click()`, userGesture: true });
