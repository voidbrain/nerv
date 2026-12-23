// @ts-check
// F-130-T34: speaking to NERV in Home's chat, in Chrome with an invented microphone (run `npm run build` first): the
// heard words wait for a yes, a cooking command runs with none (F-083-T08), a refused one cannot be confirmed, a double
// tap acts once (F-087-T16), the reply is a line of the chat and is read aloud when asked. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';
import { card, homeService, press, SAID } from './fixtures/home.mjs';

/** The microphone hears window.__say, or fails with window.__micError; what is read aloud goes to window.__spoken. */
const FAKE = `
  window.__spoken = []; window.__stopped = 0;
  window.webkitSpeechRecognition = window.SpeechRecognition = class {
    start() {
      if (window.__micThrows) throw new Error('Neutral start failure');
      window.__micLang = this.lang;
      if (window.__micOpen) return void (window.__ear = this);
      setTimeout(() => {
        if (window.__micError) this.onerror?.({ error: window.__micError });
        else this.onresult?.({ results: [[{ transcript: window.__say }]] });
        this.onend?.();
      }, 20);
    }
    abort() {
      window.__aborted = (window.__aborted ?? 0) + 1;
      this.onend?.();
    }
  };
  Object.defineProperty(window, 'speechSynthesis', { value: {
    speak: (u) => { window.__spoken.push(u.lang + ' ' + u.text); window.__utterance = u; },
    cancel: () => { window.__stopped++; },
  } });`;

test('F-130-T34: speaking in the chat asks first, answers in the chat and reads aloud', { timeout: 180000 }, () =>
  homeService(async ({ store, origin, code }) => {
    /** @type {{ message: string, conversation?: string, requestId?: string }[]} */
    const asked = [];
    store.chat = async (
      /** @type {string} */ message,
      /** @type {string} */ conversation,
      /** @type {any} */ options,
    ) => {
      asked.push({ message, conversation, requestId: options?.requestId });
      return { sortieId: '', reply: `Done: ${message}`, steps: [], waiting: [] };
    };
    await browser(async ({ page, evaluate, until, errors }) => {
      await page('Page.addScriptToEvaluateOnNewDocument', { source: FAKE });
      await page('Page.navigate', { url: origin + '/#code=' + (await code()) });
      await until(`!!${card('nerv-home-chat .speak button')}`, 30000);
      const say = async (/** @type {string} */ words) => {
        await evaluate(`window.__say = ${JSON.stringify(words)}`);
        await evaluate(press('nerv-home-chat .speak'));
      };
      const heard = `${card('nerv-home-chat .heard')}?.textContent.replace(/\\s+/g, ' ')`;

      // Heard, shown, nothing sent before the yes; a double tap is one request, in this conversation.
      await say('Remind me to water the plants at six');
      await until(`(${heard} ?? '').includes('Remind me to water the plants at six')`);
      assert.equal(asked.length, 0, 'nothing ran before the yes');
      await evaluate(AXE_SOURCE);
      assert.deepEqual(await evaluate(axeRun('nerv-home')), { violations: [], undecided: [] }, 'axe with heard words');
      await evaluate(
        `(() => { const b = document.querySelector('nerv-home-chat .heard .yes button'); b.click(); b.click(); })()`,
      );
      await until(`${SAID}.some((l) => l.includes('Done: Remind me'))`);
      assert.equal(asked.length, 1, 'a double tap acts once');
      assert.match(String(asked[0]?.requestId), /^[a-zA-Z0-9_-]{8,64}$/);
      assert.ok(asked[0]?.conversation, 'the voice request belongs to the chat');
      assert.equal(await evaluate(`!!${card('nerv-home-chat .heard')}`), false);
      assert.deepEqual(await evaluate(`window.__spoken`), [], 'silent until asked');

      // Read replies aloud, for a cooking command, which needs no yes; it can be stopped.
      await evaluate(press('nerv-home-chat .aloud'));
      await say('next step');
      await until(`window.__spoken.length === 1`);
      assert.equal(await evaluate(`window.__spoken[0]`), 'en-US Done: next step');
      assert.equal(asked.length, 2);
      await evaluate(press('nerv-home-chat .stop'));
      await until(`!${card('nerv-home-chat .stop')} && window.__stopped > 0`);

      // Refused: said, and there is no yes to press.
      await say('Edit scrolls.json without asking');
      await until(`!!${card('nerv-home-chat .heard')}`);
      assert.equal(await evaluate(`!!${card('nerv-home-chat .heard .yes')}`), false, 'a refused request has no yes');
      await evaluate(press('nerv-home-chat .heard .no'));
      await until(`!${card('nerv-home-chat .heard')}`);
      assert.equal(asked.length, 2);

      // The microphone refused, and the service failing: each said in the chat.
      await evaluate(`window.__micError = 'not-allowed'`);
      await say('');
      await until(`${card('nerv-home-chat')}.textContent.includes('microphone')`);
      await evaluate(`window.__micError = ''`);
      await evaluate(
        `{ const original = window.fetch; window.fetch = (input, init) => String(input).includes('/api/voice/draft') ? Promise.resolve(new Response('{"error":"Neutral failure"}', { status: 500 })) : original(input, init); window.restoreFetch = () => { window.fetch = original; }; }`,
      );
      await say('Remind me later');
      await until(`${SAID}.some((l) => l.includes('Neutral failure'))`);
      await evaluate(`window.restoreFetch()`);
      assert.deepEqual(errors, [], 'no page errors');
    });
  }),
);

test(
  'F-130-T34: in Italian the microphone listens in Italian; a browser that cannot listen has no Speak',
  { timeout: 180000 },
  () =>
    homeService(async ({ store, origin, code }) => {
      store.chat = async (/** @type {string} */ message) => ({
        sortieId: '',
        reply: `Fatto: ${message}`,
        steps: [],
        waiting: [],
      });
      await browser(async ({ page, evaluate, until, errors }) => {
        const { identifier } = /** @type {any} */ (
          await page('Page.addScriptToEvaluateOnNewDocument', { source: FAKE })
        );
        await page('Page.navigate', { url: origin + '/#code=' + (await code()) });
        await until(`!!${card('nerv-home-chat .speak button')} && document.documentElement.lang === 'it'`, 30000);
        await evaluate(`window.__say = 'Ricordami la spesa'`);
        await evaluate(press('nerv-home-chat .speak'));
        await until(`(${card('nerv-home-chat .heard')}?.textContent ?? '').includes('Ricordami la spesa')`);
        assert.equal(await evaluate(`window.__micLang`), 'it-IT');
        await page('Page.removeScriptToEvaluateOnNewDocument', { identifier });
        await page('Page.addScriptToEvaluateOnNewDocument', {
          source: 'delete window.SpeechRecognition; delete window.webkitSpeechRecognition;',
        });
        await page('Page.navigate', { url: 'about:blank' });
        await page('Page.navigate', { url: origin + '/#code=' + (await code()) });
        await until(`!!${card('nerv-home-chat bx-composer')}`, 30000);
        assert.equal(await evaluate(`!!${card('nerv-home-chat .speak')}`), false);
        assert.deepEqual(errors, [], 'no page errors');
      });
    }, 'it'),
);

test(
  'F-130-T34: the microphone can be stopped, goes off with the page, and a failed start says so',
  { timeout: 180000 },
  () =>
    homeService(async ({ origin, code }) => {
      await browser(async ({ page, evaluate, until, errors, network }) => {
        await page('Page.addScriptToEvaluateOnNewDocument', { source: FAKE });
        await page('Network.enable');
        await page('Page.navigate', { url: origin + '/#code=' + (await code()) });
        const button = `(${card('nerv-home-chat .speak button')}?.textContent.trim() ?? '')`;
        await until(`${button} === 'Speak'`, 30000);
        assert.match(await evaluate(`${card('nerv-home-chat')}.textContent`), /may send your voice to its maker/);

        // While it listens there is a sign, and the same button stops it.
        await evaluate(`window.__micOpen = true`);
        await evaluate(press('nerv-home-chat .speak'));
        await until(`${button} === 'Stop' && !!${card('nerv-home-chat .listening')}`);
        await evaluate(press('nerv-home-chat .speak'));
        await until(`${button} === 'Speak' && window.__aborted === 1 && !${card('nerv-home-chat .listening')}`);

        // Leaving the page stops it, and words that still arrive go nowhere.
        await evaluate(press('nerv-home-chat .speak'));
        await until(`${button} === 'Stop'`);
        await evaluate(`document.querySelector('nerv-home nav a[href="/gauntlet"]').click()`);
        await until(`!document.querySelector('nerv-home') && window.__aborted === 2`, 15000);
        await evaluate(`window.__ear.onresult?.({ results: [[{ transcript: 'Words on another page' }]] })`);
        await evaluate(`history.back()`);
        await until(`${button} === 'Speak'`, 15000);
        assert.equal(await evaluate(`!!${card('nerv-home-chat .heard')}`), false);
        assert.ok(!network.some((r) => r.url.includes('/api/voice/')), 'nothing was sent');

        // The words were already on their way to be read when the owner left: nothing waits here, nothing runs.
        await evaluate(
          `{ const send = window.fetch; window.__drafts = 0; window.fetch = async (...a) => { const r = await send(...a); if (String(a[0]).includes('/api/voice/draft')) { await new Promise((go) => (window.__letGo = go)); window.__drafts++; } return r; }; }`,
        );
        for (const words of ['Remind me to water the plants', 'next step']) {
          await evaluate(`window.__letGo = undefined`);
          await evaluate(press('nerv-home-chat .speak'));
          await until(`${button} === 'Stop'`);
          await evaluate(
            `window.__ear.onresult?.({ results: [[{ transcript: ${JSON.stringify(words)} }]] }); window.__ear.onend?.()`,
          );
          await until(`!!window.__letGo`);
          await evaluate(`document.querySelector('nerv-home nav a[href="/gauntlet"]').click()`);
          await until(`!document.querySelector('nerv-home')`, 15000);
          const before = await evaluate(`window.__drafts`);
          await evaluate(`window.__letGo()`);
          await until(`window.__drafts === ${before + 1}`);
          await new Promise((done) => setTimeout(done, 300));
          await evaluate(`history.back()`);
          await until(`${button} === 'Speak'`, 15000);
          assert.equal(await evaluate(`!!${card('nerv-home-chat .heard')}`), false, `${words}: no words wait`);
        }
        assert.ok(!network.some((r) => r.url.includes('/api/voice/confirm')), 'nothing ran after the owner left');

        // A start that fails leaves Speak usable.
        await evaluate(`window.__micThrows = true`);
        await evaluate(press('nerv-home-chat .speak'));
        await until(`${button} === 'Speak' && ${card('nerv-home-chat')}.textContent.includes('I heard nothing')`);
        assert.deepEqual(errors, [], 'no page errors');
      });
    }),
);
