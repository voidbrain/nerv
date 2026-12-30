// @ts-check
// F-130-T34: speaking to NERV in Home's chat, in Chrome with an invented microphone (run `npm run build` first): the
// heard words wait for a yes, a cooking command runs with none (F-083-T08), a refused one cannot be confirmed, a double
// tap acts once (F-087-T16), the reply is a line of the chat and is read aloud when asked. B-605: only a whole command of
// this chat's open cooking session needs no yes, and Speak silences the voice. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';
import { card, hold, homeService, press, SAID, TOO_SMALL } from './fixtures/home.mjs';
import { cookingPackManifest } from '../src/cooking-pack.ts';

/**
 * The microphone hears window.__say, or fails with window.__micError; what is read aloud goes to window.__spoken, in the
 * voice picked from window.__voices.
 */
const FAKE = `
  window.__spoken = []; window.__stopped = 0; window.__voices = []; window.__starts = 0;
  window.webkitSpeechRecognition = window.SpeechRecognition = class {
    start() {
      window.__starts++;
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
  // The browser's own class takes only the browser's own voices.
  window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };
  Object.defineProperty(window, 'speechSynthesis', { value: {
    speak: (u) => { window.__spoken.push(u.lang + ' ' + u.text); window.__utterance = u; },
    getVoices: () => window.__voices,
    addEventListener: (type, heard) => { window.__voicesChanged = heard; },
    cancel: () => { window.__stopped++; },
  } });`;

/** How wide the hint in the message box is, and the room it has. */
const HINT = `(() => {
  const input = document.querySelector('nerv-home-chat bx-composer input');
  const style = getComputedStyle(input);
  const pen = document.createElement('canvas').getContext('2d');
  pen.font = style.font;
  return [Math.ceil(pen.measureText(input.placeholder).width), input.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)];
})()`;

const ON_SPEAK = `!!document.activeElement?.closest('nerv-home-chat .speak')`;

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
    store.handsFree = (/** @type {string} */ message) => message === 'next step';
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
      assert.equal(await evaluate(ON_SPEAK), true, 'after the yes the focus is on Speak');
      assert.deepEqual(await evaluate(`window.__spoken`), [], 'silent until asked');

      // A voice that comes from the network is said before anything is read; the computer's own is preferred.
      const online = `${card('nerv-home-chat')}.textContent.includes('no voice of its own')`;
      const voices = (/** @type {object[]} */ list) =>
        evaluate(`window.__voices = ${JSON.stringify(list)}; window.__voicesChanged()`);
      const far = { name: 'Far', lang: 'en-US', localService: false };
      await voices([far, { name: 'Vicina', lang: 'it-IT', localService: true }]);
      await until(online);
      await voices([far, { name: 'Near', lang: 'en-GB', localService: true }]);
      await until(`!${online}`);

      // Read replies aloud, for a cooking command, which needs no yes; it can be stopped.
      await evaluate(press('nerv-home-chat .aloud'));
      await say('next step');
      await until(`window.__spoken.length === 1`);
      assert.equal(await evaluate(`window.__spoken[0]`), 'en-US Done: next step');
      assert.equal(await evaluate(`window.__utterance.voice?.name`), 'Near');
      assert.equal(asked.length, 2);
      await evaluate(press('nerv-home-chat .stop'));
      await until(`!${card('nerv-home-chat .stop')} && window.__stopped > 0`);

      // Refused: said, and there is no yes to press.
      await say('Edit scrolls.json without asking');
      await until(`!!${card('nerv-home-chat .heard')}`);
      assert.equal(await evaluate(`!!${card('nerv-home-chat .heard .yes')}`), false, 'a refused request has no yes');
      await evaluate(press('nerv-home-chat .heard .no'));
      await until(`!${card('nerv-home-chat .heard')} && ${ON_SPEAK}`);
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

      // A yes whose request fails is said in the chat.
      const failing = (/** @type {string} */ path) =>
        evaluate(
          `{ const original = window.fetch; window.fetch = (input, init) => String(input).includes('/api/voice/${path}') ? Promise.resolve(new Response('{"error":"Neutral ${path} failure"}', { status: 500 })) : original(input, init); window.restoreFetch = () => { window.fetch = original; }; }`,
        );
      await failing('confirm');
      await say('Remind me at noon');
      await until(`!!${card('nerv-home-chat .heard .yes')}`);
      await evaluate(press('nerv-home-chat .heard .yes'));
      await until(`${SAID}.some((l) => l.includes('Neutral confirm failure'))`);
      await evaluate(`window.restoreFetch()`);

      // The answer is there, but its voice fails, in the service or in the browser: that is said too, and goes with the next one.
      const unread = `(${card('nerv-home-chat')}.textContent.includes('could not be read aloud'))`;
      const answered = async (/** @type {string} */ words) => {
        await say(words);
        await until(`!!${card('nerv-home-chat .heard .yes')}`);
        await evaluate(press('nerv-home-chat .heard .yes'));
        await until(`${SAID}.some((l) => l.includes(${JSON.stringify('Done: ')} + ${JSON.stringify(words)}))`);
      };
      await failing('speak');
      await answered('Remind me at one');
      await until(unread);
      await evaluate(`window.restoreFetch(); window.__utterance = null`);
      await answered('Remind me at two');
      await until(`!!window.__utterance && !${unread}`);
      await evaluate(`window.__utterance.onerror({ error: 'interrupted' })`);
      assert.equal(await evaluate(unread), false, 'a voice that was stopped is no failure');
      await evaluate(`window.__utterance.onerror({ error: 'synthesis-failed' })`);
      await until(`${unread} && !${card('nerv-home-chat .stop')}`);
      assert.deepEqual(errors, [], 'no page errors');
    });
  }),
);

for (const [language, line] of /** @type {const} */ ([
  ['it', 'Questa risposta viene da un’immagine: non la leggo ad alta voce'],
  ['en', 'This answer comes from a picture: I do not read it aloud'],
]))
  test(
    `an answer that knows a picture is read aloud only by a voice of this computer, in ${language}`,
    { timeout: 180000 },
    () =>
      homeService(async ({ store, origin, code }) => {
        store.chat = async (/** @type {string} */ message) => ({
          ...{ sortieId: '', reply: `Zafferano: ${message}`, steps: [], waiting: [] },
          ...(message.includes('label') ? { picture: true } : {}),
        });
        await browser(async ({ page, evaluate, until, errors, network }) => {
          await page('Page.addScriptToEvaluateOnNewDocument', { source: FAKE });
          await page('Network.enable');
          await page('Page.navigate', { url: origin + '/#code=' + (await code()) });
          await until(
            `!!${card('nerv-home-chat .speak button')} && document.documentElement.lang === '${language}'`,
            30000,
          );
          const ask = async (/** @type {string} */ words) => {
            await evaluate(`window.__say = ${JSON.stringify(words)}`);
            await evaluate(press('nerv-home-chat .speak'));
            await until(`!!${card('nerv-home-chat .heard .yes')}`);
            await evaluate(press('nerv-home-chat .heard .yes'));
            await until(`${SAID}.some((l) => l.includes(${JSON.stringify('Zafferano: ' + words)}))`);
          };
          const voices = (/** @type {object[]} */ list) =>
            evaluate(`window.__voices = ${JSON.stringify(list)}; window.__voicesChanged()`);
          const locale = language === 'it' ? 'it-IT' : 'en-US';
          const told = `${card('nerv-home-chat')}.textContent.includes(${JSON.stringify(line)})`;
          await voices([{ name: 'Far', lang: locale, localService: false }]);
          await evaluate(press('nerv-home-chat .aloud'));

          await ask('the label one');
          await until(told);
          assert.deepEqual(await evaluate(`window.__spoken`), []);
          // Any other answer is read as before, and the line goes.
          await ask('the time');
          await until(`window.__spoken.length === 1 && !${told}`);
          // With a voice of this computer the answer is read too.
          await voices([{ name: 'Near', lang: locale, localService: true }]);
          await ask('the label two');
          await until(`window.__spoken.length === 2`);
          assert.equal(await evaluate(`window.__utterance.voice?.name`), 'Near');
          assert.equal(await evaluate(told), false);
          assert.equal(network.filter((r) => r.url.includes('/api/voice/speak')).length, 2);
          assert.deepEqual(errors, [], 'no page errors');
        });
      }, language),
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
    homeService(async ({ store, origin, code }) => {
      store.handsFree = (/** @type {string} */ message) => message === 'next step';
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

test(
  'F-130-T34, B-605: cooking by voice needs no yes in the chat that cooks, takes one result a press, and never hears NERV',
  { timeout: 180000 },
  () =>
    homeService(async ({ store, origin, code }) => {
      const body = 'Ingredients:\n- 200 g oat flour\n\nSteps:\n1. Whisk the flour.\n2. Rest it.\n3. Bake.';
      /** @type {string[]} */
      const asked = [];
      store.handsFree = (/** @type {string} */ message, conversation = 'cli') =>
        cookingPackManifest.handsFree?.(message, conversation);
      store.chat = async (/** @type {string} */ message, /** @type {string} */ conversation) => {
        asked.push(message);
        const reply = await cookingPackManifest.handleChatMessage?.(
          message,
          conversation,
          /** @type {any} */ ({ findDocument: async () => ({ title: 'Oat Cake', body }) }),
        );
        return { sortieId: '', reply: reply ?? `Done: ${message}`, steps: [], waiting: [] };
      };
      await browser(async ({ page, evaluate, until, errors }) => {
        await page('Page.addScriptToEvaluateOnNewDocument', { source: FAKE });
        await page('Page.addScriptToEvaluateOnNewDocument', {
          source: `window.__micOpen = true; { const send = window.fetch; window.fetch = async (...a) => {
            const answer = await send(...a);
            if (String(a[0]).includes('/api/voice/speak') && window.__hold) await new Promise((go) => (window.__letGo = go));
            return answer; }; }`,
        });
        await page('Page.navigate', { url: origin + '/#code=' + (await code()) });
        await until(`!!${card('nerv-home-chat .speak button')}`, 30000);
        const speak = press('nerv-home-chat .speak');
        /** Presses Speak and says it, `times` over in the one press; the browser can give a result twice. */
        const say = async (/** @type {string} */ words, times = 1) => {
          await evaluate(speak);
          await until(`!!${card('nerv-home-chat .listening')}`);
          await evaluate(
            `{ const heard = window.__ear.onresult; for (let n = 0; n < ${times}; n++) heard?.({ results: [[{ transcript: ${JSON.stringify(words)} }]] }); window.__ear.onend?.(); }`,
          );
        };
        const waits = `!!${card('nerv-home-chat .heard .yes')}`;
        const yes = press('nerv-home-chat .heard .yes');
        const said = (/** @type {string} */ words) =>
          until(`${SAID}.some((l) => l.includes(${JSON.stringify(words)}))`);
        await evaluate(press('nerv-home-chat .aloud'));

        // Nothing cooks: the command waits. A recipe is started with a yes.
        await say('next step');
        await until(waits);
        await evaluate(press('nerv-home-chat .heard .no'));
        await say('cook the oat cake');
        await until(waits);
        assert.deepEqual(asked, []);
        await evaluate(yes);
        await until(`window.__spoken.length === 1`);

        // While it cooks a whole command runs at once, and a result given twice moves one step.
        await say('first step');
        await said('Step 1/3: Whisk the flour.');
        // An answer that comes while the microphone is open is not read, so it is read before Speak is pressed again.
        await until(`window.__spoken.length === 2`);
        await say('next step', 2);
        await said('Step 2/3: Rest it.');
        await new Promise((done) => setTimeout(done, 500));
        assert.deepEqual(asked, ['cook the oat cake', 'first step', 'next step'], 'one result a press');
        await until(`window.__spoken.length === 3`);

        // Speak silences NERV before it listens. A sentence with a cooking word in it still waits for the yes.
        const stopped = await evaluate(`window.__stopped`);
        await evaluate(speak);
        assert.ok((await evaluate(`window.__stopped`)) > stopped, 'Speak stops the voice');
        await until(`!${card('nerv-home-chat .stop')}`);
        await evaluate(speak);
        await until(`!${card('nerv-home-chat .listening')}`);
        await say('Delete the shopping list when you are ready');
        await until(waits);
        assert.equal(asked.length, 3, 'nothing is sent before the yes');

        // An answer that comes while the microphone is open is not read into it.
        await evaluate(`window.__hold = true; window.__letGo = undefined`);
        await evaluate(yes);
        await until(`!!window.__letGo`);
        await evaluate(speak);
        await until(`!!${card('nerv-home-chat .listening')}`);
        await evaluate(`window.__letGo()`);
        await new Promise((done) => setTimeout(done, 300));
        assert.equal(await evaluate(`window.__spoken.length`), 3, 'silent while it listens');
        assert.deepEqual(errors, [], 'no page errors');
      });
    }),
);

test('F-130-T34: a key held down on the yes sends once and does not open the microphone', { timeout: 180000 }, () =>
  homeService(async ({ store, origin, code }) => {
    let asked = 0;
    store.chat = async () => (asked++, { sortieId: '', reply: 'Done.', steps: [], waiting: [] });
    await browser(async ({ page, evaluate, until, errors }) => {
      await page('Page.addScriptToEvaluateOnNewDocument', { source: FAKE });
      await page('Page.navigate', { url: origin + '/#code=' + (await code()) });
      await until(`!!${card('nerv-home-chat .speak button')}`, 30000);
      let starts = 0;
      let yes = 0;
      for (const key of /** @type {const} */ (['Enter', ' ']))
        for (const answer of ['.yes', '.no']) {
          await evaluate(`window.__say = 'Remind me to water the plants'`);
          await evaluate(press('nerv-home-chat .speak'));
          starts++;
          await until(`!!${card(`nerv-home-chat .heard ${answer} button`)}`);
          await evaluate(`${card(`nerv-home-chat .heard ${answer} button`)}.focus()`);
          const what = `${answer} with ${JSON.stringify(key)}`;
          await hold(page, key, 1200, async () => {
            assert.equal(await evaluate(ON_SPEAK), false, `${what}: Speak has no focus while the key is down`);
          });
          await until(`${ON_SPEAK} && !${card('nerv-home-chat .heard')}`);
          await new Promise((done) => setTimeout(done, 300));
          assert.equal(await evaluate(`window.__starts`), starts, `${what}: the microphone stays closed`);
          if (answer === '.yes') yes++;
          assert.equal(asked, yes, `${what}: sent once`);
        }
      // Held on Speak itself: it listens, and does not stop and start again.
      await evaluate(`window.__micOpen = true; ${card('nerv-home-chat .speak button')}.focus()`);
      await hold(page, 'Enter', 1200);
      assert.equal(await evaluate(`window.__starts`), starts + 1, 'one press of Speak');
      assert.equal(await evaluate(`!!${card('nerv-home-chat .listening')}`), true);
      assert.deepEqual(errors, [], 'no page errors');
    });
  }),
);

test(
  'F-130-T34: the chat holds a long question that waits, and a long talk scrolls, on a phone and a wide page',
  { timeout: 180000 },
  () =>
    homeService(async ({ store, origin, code }) => {
      const long = 'Remind me to water the plants on the balcony and the ones by the stairs. '.repeat(4).trim();
      store.chat = async () => ({ sortieId: '', reply: long.repeat(6), steps: [], waiting: [] });
      await browser(async ({ page, evaluate, until, errors }) => {
        await page('Page.addScriptToEvaluateOnNewDocument', {
          source: FAKE + `window.__voices = [{ lang: 'xx', localService: false, name: 'Neutral far voice' }];`,
        });
        for (const lang of ['en', 'it'])
          for (const width of [320, 360, 390, 481, 1440]) {
            const name = `${lang} at ${width}`;
            await page('Emulation.setDeviceMetricsOverride', {
              width,
              height: 740,
              deviceScaleFactor: 1,
              mobile: width < 700,
            });
            await page('Page.navigate', { url: 'about:blank' });
            await page('Page.navigate', { url: origin + '/#code=' + (await code()) });
            await until(`!!${card('nerv-home-chat .speak button')}`, 30000);
            await evaluate(
              `(() => { const s = ${card('nerv-language-control select')}; s.value = '${lang}'; s.dispatchEvent(new Event('change')); })()`,
            );
            await until(`document.documentElement.lang === '${lang}'`);
            const [hint, room] = await evaluate(HINT);
            assert.ok(hint <= room, `${name}: the hint in the message box is ${hint} px wide, and has ${room}`);
            await evaluate(`window.__say = ${JSON.stringify(long)}`);
            await evaluate(press('nerv-home-chat .speak'));
            await until(`!!${card('nerv-home-chat .heard .yes')}`);
            assert.deepEqual(await evaluate(TOO_SMALL), [], name + ': the card holds the question');
            await evaluate(AXE_SOURCE);
            const clean = { violations: [], undecided: [] };
            assert.deepEqual(await evaluate(axeRun('nerv-home')), clean, name + ': axe');
            // Sent: the long answer scrolls in the talk, and the card stays about a screen high.
            await evaluate(press('nerv-home-chat .heard .yes'));
            await until(`${SAID}.some((l) => l.length > 1500)`);
            const [talk, whole, high] = await evaluate(
              `(() => { const l = ${card('nerv-home-chat bx-message-log')}; return [l.clientHeight, l.scrollHeight, ${card('nerv-home-chat')}.offsetHeight]; })()`,
            );
            assert.ok(talk >= 120 && whole > talk, `${name}: the talk scrolls, ${talk} of ${whole}`);
            assert.ok(high <= 740, `${name}: the card is ${high} px high`);
            assert.deepEqual(await evaluate(TOO_SMALL), [], name + ': the card holds the talk');
          }
        assert.deepEqual(errors, [], 'no page errors');
      });
    }),
);

test(
  'F-130-T34: the buttons of a heard question come into view on a low screen; a page that shows them stays',
  { timeout: 180000 },
  () =>
    homeService(async ({ origin, code }) => {
      await browser(async ({ page, evaluate, until, errors }) => {
        await page('Page.addScriptToEvaluateOnNewDocument', { source: FAKE });
        for (const [width, height] of [
          [390, 360],
          [390, 740],
          [1440, 900],
        ]) {
          const name = `${width} x ${height}`;
          await page('Emulation.setDeviceMetricsOverride', {
            width,
            height,
            deviceScaleFactor: 1,
            mobile: width < 700,
          });
          await page('Page.navigate', { url: 'about:blank' });
          await page('Page.navigate', { url: origin + '/#code=' + (await code()) });
          // With the state line, which moves the cards when it comes.
          await until(
            `!!${card('nerv-home-chat .speak button')} && !!document.querySelector('nerv-home .state [data-tone="danger"]')`,
            30000,
          );
          // As the owner has it: Speak at the edge of a low screen, the whole chat on a higher one.
          const place = height === 360 ? `.speak').scrollIntoView({ block: 'end' })` : `bx-card').scrollIntoView()`;
          await evaluate(`document.querySelector('nerv-home-chat ${place}`);
          const before = await evaluate('scrollY');
          const words = 'Remind me to water the plants on the balcony and the ones by the stairs. ';
          await evaluate(`window.__say = ${JSON.stringify(words.repeat(height === 360 ? 4 : 1))}`);
          await evaluate(press('nerv-home-chat .speak'));
          await until(`!!${card('nerv-home-chat .heard .yes')}`);
          const inView = `(() => { const b = ${card('nerv-home-chat .heard .acts')}.getBoundingClientRect(); return b.top >= 0 && b.bottom <= innerHeight; })()`;
          await until(inView, 3000);
          if (height > 360) assert.equal(await evaluate('scrollY'), before, `${name}: the page stays`);
          else assert.ok((await evaluate('scrollY')) > before, `${name}: the page moved to the buttons`);
        }
        assert.deepEqual(errors, [], 'no page errors');
      });
    }),
);

test('B-605-T02: an answer whose voice comes late is not read over a newer one', { timeout: 180000 }, () =>
  homeService(async ({ store, origin, code }) => {
    store.chat = async (/** @type {string} */ message) => ({
      sortieId: '',
      reply: `Done: ${message}`,
      steps: [],
      waiting: [],
    });
    await browser(async ({ page, evaluate, until, errors }) => {
      await page('Page.addScriptToEvaluateOnNewDocument', { source: FAKE });
      // The first answer's voice waits here until it is let go; the second one's comes at once.
      await page('Page.addScriptToEvaluateOnNewDocument', {
        source: `{ const send = window.fetch; window.fetch = async (...a) => {
          const answer = await send(...a);
          if (String(a[0]).includes('/api/voice/speak') && !window.__letGo) await new Promise((go) => (window.__letGo = go));
          return answer; }; }`,
      });
      await page('Page.navigate', { url: origin + '/#code=' + (await code()) });
      await until(`!!${card('nerv-home-chat .speak button')}`, 30000);
      await evaluate(press('nerv-home-chat .aloud'));
      const ask = async (/** @type {string} */ words) => {
        await evaluate(`window.__say = ${JSON.stringify(words)}`);
        await evaluate(press('nerv-home-chat .speak'));
        await until(`!!${card('nerv-home-chat .heard .yes')}`);
        await evaluate(press('nerv-home-chat .heard .yes'));
        await until(`${SAID}.some((l) => l.includes(${JSON.stringify(`Done: ${words}`)}))`);
      };
      await ask('Water the plants');
      await until(`!!window.__letGo`);
      await ask('Feed the cat');
      await until(`window.__spoken.length === 1`);
      const stopped = await evaluate(`window.__stopped`);
      await evaluate(`window.__letGo()`);
      await new Promise((done) => setTimeout(done, 500));
      assert.deepEqual(
        await evaluate(`window.__spoken`),
        ['en-US Done: Feed the cat'],
        'the newest answer is the one read',
      );
      assert.equal(await evaluate(`window.__stopped`), stopped, 'and it is read to its end');
      assert.deepEqual(errors, [], 'no page errors');
    });
  }),
);
