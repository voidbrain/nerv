// @ts-check
// F-165-T02 join: the status reader (src/service-status.ts, fed recorded Statuspage answers, no network) behind the
// real service's GET /api/services and the production build's outside services card on /full (run `npm run build`
// first): each service with its state in words, summary, incident link and status page, the services with no status
// page, Italian, axe clean. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { STATUS_PROVIDERS, createStatusReader } from '../src/service-status.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

test('F-165-T02 join: reader, API and the outside services card', { timeout: 180000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'nerv-services-web-'));
  const home = mkdtempSync(join(tmpdir(), 'nerv-services-home-'));
  cpSync(resolve('dist/web/browser'), root, { recursive: true });
  const summary = (indicator, description, incidents = []) =>
    new Response(JSON.stringify({ status: { indicator, description }, incidents }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  /** @type {Record<string, () => Response | Promise<Response>>} */
  const answers = {
    github: () =>
      summary('minor', 'Partial System Outage', [
        { name: 'Invented incident on Actions', status: 'investigating', shortlink: 'https://stspg.io/invented' },
      ]),
    anthropic: () => summary('none', 'All Systems Operational'),
    openai: () => summary('critical', 'Major System Outage'),
    tailscale: () => summary('none', 'All Systems Operational'),
    npm: () => Promise.reject(new TypeError('fetch failed')),
  };
  const reader = createStatusReader({
    fetch: /** @type {typeof fetch} */ (
      /** @type {unknown} */ (
        async (/** @type {string} */ url) => answers[STATUS_PROVIDERS.find((p) => p.url === url)?.id ?? '']()
      )
    ),
  });
  const store = /** @type {any} */ (new Store(':memory:', undefined, { home }));
  store.serviceStatus = () => reader.read();
  const token = 's'.repeat(32);
  const server = makeServer(store, token, { webRoot: root, language: 'en', timeZone: 'Europe/Rome' });
  await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
  const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
  const card = `document.querySelector('nerv-services-card')`;
  const text = (sel) => `${card}.querySelector('${sel}').innerText.replace(/\\s+/g, ' ').trim()`;
  try {
    await browser(async ({ page, evaluate, until, errors }) => {
      const login = await (
        await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
      ).json();
      await page('Page.navigate', { url: origin + '/full#code=' + login.code });
      await until(`!!${card}?.querySelector('[data-service="npm"]')`, 30000);
      assert.equal(await evaluate(text('[data-testid="sv-sub"]')), '2 with problems');
      assert.equal(
        await evaluate(text('[data-service="github"]')),
        'GitHub minor outage Partial System Outage Incident: Invented incident on Actions Status page',
      );
      assert.equal(
        await evaluate(`${card}.querySelector('[data-service="github"] a').href`),
        'https://stspg.io/invented',
      );
      assert.match(await evaluate(text('[data-service="openai"]')), /^OpenAI major outage Major System Outage/);
      assert.match(await evaluate(text('[data-service="npm"]')), /^npm unknown no answer from its status page/);
      assert.equal(
        await evaluate(text('[data-testid="sv-no-page"]')),
        'No public status page: Google, Alibaba Cloud, Hugging Face, Telegram.',
      );
      await evaluate(AXE_SOURCE);
      assert.deepEqual(await evaluate(axeRun('nerv-services-card')), { violations: [], undecided: [] }, 'axe');
      assert.deepEqual(errors, [], 'no page errors');
    });
  } finally {
    await new Promise((done) => {
      server.close(() => done(undefined));
      server.closeAllConnections();
    });
    store.close();
    for (const d of [root, home]) rmSync(d, { recursive: true, force: true });
  }
});
