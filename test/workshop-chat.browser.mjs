// @ts-check
// F-164-T57 (owner 2026-12-04: "a chat (float button click to expand popover?) in the workshop too, to talk to
// misato?"): the Workshop's floating button opens a chat popover that sends to the service's /api/chat, with the
// selected card as its About line, and shows Misato's answer. Italian and English; axe clean with it open; a phone
// width. In Chrome (run `npm run build` first). Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

const WORDS = {
  en: {
    button: 'Talk to Misato',
    message: 'Message to Misato: ask about a step, a project or what to do next',
    send: 'Send',
    about: 'About',
  },
  it: {
    button: 'Parla con Misato',
    message: 'Messaggio a Misato: chiedi di un passo, di un progetto o di cosa fare dopo',
    send: 'Invia',
    about: 'Riguardo a',
  },
};

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(
    `the Workshop chat popover sends to Misato with the selected card as its About line (${language})`,
    { timeout: 180000 },
    async () => {
      const w = WORDS[language];
      const root = mkdtempSync(join(tmpdir(), 'nerv-wchat-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-wchat-home-'));
      cpSync(resolve('dist/web/browser'), root, { recursive: true });
      const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
        version: 1,
        nodes: [
          {
            id: 'alpha:F-001-T01',
            repo: 'alpha',
            stepId: 'F-001-T01',
            parent: 'F-001',
            kind: 'step',
            title: 'Invented owner check',
            status: 'planned',
            state: 'available',
            areas: ['core'],
            area: 'core',
            ownerKind: 'check',
            ownerHours: 0.25,
            agentHours: 0,
            remainingHours: 0.25,
            dependsOn: [],
            source: { file: 'docs/work/tasks/F-001-T01.json', url: null },
          },
        ],
        edges: [],
        repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
      });
      /** @type {{ message: string, conversation?: string, about?: string }[]} */
      const asked = [];
      const store = new Store(':memory:', undefined, { home });
      Object.assign(store, {
        liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
        chat: async (
          /** @type {string} */ message,
          /** @type {string | undefined} */ conversation,
          /** @type {{ about?: string } | undefined} */ options,
        ) => {
          asked.push({ message, conversation, about: options?.about });
          return { sortieId: 'S-0001', reply: 'It is alpha:F-001-T01, planned.', steps: [], waiting: [] };
        },
      });
      const token = 's'.repeat(32);
      const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      const q = (sel) => `document.querySelector(${JSON.stringify(sel)})`;
      const text = (sel) => `(${q(sel)}?.innerText ?? '').replace(/\\s+/g, ' ')`;
      try {
        await browser(async ({ page, evaluate, until, errors }) => {
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
          await until(`!!${q('[data-testid="li-tab-graph"]')}`, 30000);
          await until(`document.documentElement.lang === '${language}'`, 10000);
          await evaluate(`${q('[data-testid="li-tab-graph"]')}.click()`);
          await until(`!!${q('nerv-workshop-chat button')}`, 10000);
          // A card selected first: its id is the chat's context.
          await until(`!!${q('.wg-node[data-node-id="alpha:F-001-T01"]')}`, 10000);
          await evaluate(`${q('.wg-node[data-node-id="alpha:F-001-T01"]')}.click()`);
          const button = `[...document.querySelectorAll('nerv-workshop-chat button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent).trim() === ${JSON.stringify(w.button)})`;
          await evaluate(`${button}.click()`);
          const box = `[...document.querySelectorAll('[data-testid="wc-chat"] textarea, [data-testid="wc-chat"] input')].find((b) => b.getAttribute('aria-label') === ${JSON.stringify(w.message)} || b.labels?.[0]?.textContent.trim() === ${JSON.stringify(w.message)})`;
          await until(`!!${box}`, 5000);
          assert.match(await evaluate(text('[data-testid="wc-chat"]')), new RegExp(`${w.about}.*alpha:F-001-T01`));
          await evaluate(AXE_SOURCE);
          assert.deepEqual(await evaluate(axeRun('nerv-workshop-chat')), { violations: [], undecided: [] });
          await evaluate(
            `{const b=${box};b.value='when will the fix be on?';b.dispatchEvent(new Event('input',{bubbles:true}))}`,
          );
          await evaluate(
            `[...document.querySelectorAll('[data-testid="wc-chat"] button')].find((b) => b.textContent.trim() === ${JSON.stringify(w.send)}).click()`,
          );
          await until(`(${text('[data-testid="wc-chat"]')}).includes('It is alpha:F-001-T01, planned.')`, 10000);
          assert.equal(asked.length, 1);
          assert.equal(asked[0].message, 'when will the fix be on?');
          assert.equal(asked[0].about, 'Workshop · alpha:F-001-T01');
          assert.match(String(asked[0].conversation), /^dashboard:/);

          // A phone: the open chat fits the width.
          await page('Emulation.setDeviceMetricsOverride', {
            width: 390,
            height: 800,
            deviceScaleFactor: 1,
            mobile: true,
          });
          assert.ok(
            await evaluate(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`),
            'no sideways scroll at 390 px',
          );
          assert.deepEqual(errors, [], 'no page errors');
        });
      } finally {
        await new Promise((done) => {
          server.close(() => done(undefined));
          server.closeAllConnections();
        });
        store.close();
        rmSync(root, { recursive: true, force: true });
        rmSync(home, { recursive: true, force: true });
      }
    },
  );
}
