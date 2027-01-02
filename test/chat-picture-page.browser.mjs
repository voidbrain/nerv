// @ts-check
// A picture for Misato on the page, in Chrome with the production build (run `npm run build` first): pasted, dropped or
// chosen, shown before it goes, removed, and sent only with Send, on Home, in the floating chat and at a phone's width,
// in Italian and English. What NERV stores is read back and drawn: it is the same picture without its hidden data. The
// pictures are drawn in the page and Misato is a stand-in. Set NERV_SHOTS to a folder for screenshots.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ChatPictures } from '../src/chat-pictures.ts';
import { jpegTurn, MAX_PICTURE_BYTES } from '../src/picture-limits.ts';
import { pictureSize } from '../src/picture-words.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';
import { drawn, give } from './fixtures/drop-picture.mjs';
import { drawnJpeg, exif, HIDDEN } from './fixtures/drawn-pictures.ts';
import { homeService, SAID } from './fixtures/home.mjs';

const WORDS = {
  it: {
    add: 'Aggiungi un’immagine',
    ask: 'Che cosa vedi qui?',
    remove: 'Togli',
    alt: /^Immagine da mandare a Misato: /,
  },
  en: { add: 'Add a picture', ask: 'What do you see here?', remove: 'Remove', alt: /^Picture to send to Misato: / },
};
const chat = `document.querySelector('nerv-home-chat')`;
const box = `${chat}.querySelector('.bx-composer-input')`;
const shown = `${chat}.querySelector('nerv-chat-picture img')`;
const note = `[...${chat}.querySelectorAll('nerv-chat-picture .note')].map((n) => n.textContent.trim()).join(' ')`;
const button = (/** @type {string} */ words) =>
  `[...${chat}.querySelectorAll('button')].find((b) => b.textContent.trim() === ${JSON.stringify(words)})`;
const send = `${chat}.querySelector('bx-composer form').requestSubmit()`;

/**
 * @param {'it' | 'en'} language
 * @param {(on: any) => Promise<void>} work
 */
const onHome = (language, work) =>
  homeService(async ({ store, home, origin, code }) => {
    /** @type {{ message: string, picture?: string }[]} */
    const asked = [];
    store.pictures = new ChatPictures(home);
    store.chat = async (
      /** @type {string} */ message,
      /** @type {string} */ _conversation,
      /** @type {any} */ options,
    ) => {
      asked.push({ message, ...(options?.picture ? { picture: options.picture } : {}) });
      return { sortieId: 'sortie-' + asked.length, reply: 'Una finestra con una riga.', steps: [], waiting: [] };
    };
    const stored = () => {
      try {
        return readdirSync(join(home, 'chat-pictures')).map((n) => readFileSync(join(home, 'chat-pictures', n)));
      } catch {
        return [];
      }
    };
    await browser(async (tools) => {
      const { page, until } = tools;
      await page('Page.navigate', { url: origin + '/#code=' + (await code()) });
      await until(`!!${button(WORDS[language].add)} && !!${box}`, 30000);
      const shot = async (/** @type {string} */ name) => {
        if (!process.env.NERV_SHOTS) return;
        const { data } = await page('Page.captureScreenshot', { format: 'png' });
        writeFileSync(join(process.env.NERV_SHOTS, name + '.png'), Buffer.from(data, 'base64'));
      };
      await work({ ...tools, asked, stored, shot, store, origin });
      assert.deepEqual(tools.errors, [], 'no page errors');
    });
  }, language);

for (const language of /** @type {const} */ (['it', 'en']))
  test(`a pasted picture is shown, removed, and goes only with Send (${language})`, { timeout: 180000 }, () =>
    onHome(language, async ({ evaluate, until, asked, stored, shot }) => {
      const w = WORDS[language];
      await shot(`home-${language}-1-start`);
      assert.equal(await evaluate(give('paste', box, [drawn()])), true, 'the page takes the picture');
      await until(`!!${shown}?.complete && ${shown}.naturalWidth === 640`);
      assert.match(await evaluate(`${shown}.alt`), w.alt);
      assert.equal(await evaluate(`${box}.value`), w.ask, 'a question is ready');
      assert.equal(await evaluate(`document.activeElement === ${box}`), true);
      assert.equal(await evaluate(note), '');
      await shot(`home-${language}-2-chosen`);
      await evaluate(AXE_SOURCE);
      assert.deepEqual(await evaluate(axeRun('nerv-home-chat')), { violations: [], undecided: [] });
      // Nothing left the page, and Remove leaves nothing behind.
      assert.deepEqual([stored().length, asked.length], [0, 0]);
      await evaluate(`${button(w.remove)}.click()`);
      await until(`!${shown}`);
      assert.equal(await evaluate(`${box}.value`), '');
      assert.equal(await evaluate(`document.activeElement === ${box}`), true);

      await evaluate(give('paste', box, [drawn()]));
      await until(`!!${shown}`);
      assert.equal(stored().length, 0);
      await evaluate(send);
      await until(`${SAID}.some((l) => l.includes('Una finestra con una riga.'))`);
      assert.equal(asked.length, 1);
      assert.equal(asked[0].message, w.ask);
      assert.match(asked[0].picture, /^[0-9a-f-]{36}$/);
      assert.deepEqual(pictureSize(stored()[0]), { width: 640, height: 400 });
      assert.equal(await evaluate(`!!${shown}`), false, 'the next message has no picture');
      await shot(`home-${language}-3-answered`);
      // The next message goes without one.
      await evaluate(`(${box}.value = 'Grazie', ${box}.dispatchEvent(new Event('input', { bubbles: true })))`);
      await evaluate(send);
      await until(`${SAID}.filter((l) => l.includes('Una finestra con una riga.')).length === 2`);
      assert.deepEqual(asked[1], { message: 'Grazie' });
    }),
  );

test('dropped anywhere on the chat it is taken, and a drop beside it never opens the file', { timeout: 180000 }, () =>
  onHome('it', async ({ evaluate, until, asked, stored, shot }) => {
    const log = `${chat}.querySelector('bx-message-log')`;
    assert.equal(await evaluate(give('dragover', log, [drawn()])), true);
    await until(`!!${chat}.querySelector('nerv-chat-picture.dragging')`);
    await shot('home-it-4-dragged-over');
    assert.equal(
      await evaluate(give('drop', log, [drawn({ name: 'prima.png' }), drawn({ name: 'seconda.png' })])),
      true,
    );
    await until(`${shown}?.alt.endsWith('prima.png')`);
    assert.match(await evaluate(note), /ho tenuto la prima/);
    // The owner's own question stays, and another picture takes the place of the first.
    await evaluate(`(${box}.value = 'Che errore è?', ${box}.dispatchEvent(new Event('input', { bubbles: true })))`);
    await evaluate(give('drop', log, [drawn({ name: 'altra.png' })]));
    await until(`${shown}?.alt.endsWith('altra.png')`);
    assert.equal(await evaluate(`${box}.value`), 'Che errore è?');
    // Beside the chat: the browser must not open it, and the chat takes nothing.
    const beside = `document.querySelector('nerv-home header')`;
    assert.equal(await evaluate(give('dragover', beside, [drawn({ name: 'fuori.png' })])), true);
    for (const target of [beside, 'document.body'])
      assert.equal(await evaluate(give('drop', target, [drawn({ name: 'fuori.png' })])), true);
    // A picture without its extension has an empty type; a text says what it is and is left alone.
    const unnamed = `new File(['x'], 'schermata', { type: '' })`;
    for (const what of /** @type {const} */ (['dragover', 'drop'])) {
      assert.equal(await evaluate(give(what, beside, [unnamed])), true, `${what}, an empty type`);
      assert.equal(await evaluate(give(what, beside, [`new File(['x'], 'a.txt', { type: 'text/plain' })`])), false);
    }
    // A model for the printer has an empty type too: a place that takes files itself keeps it, and says so by its cursor.
    assert.equal(
      await evaluate(`(() => {
        const place = document.querySelector('nerv-home header').appendChild(document.createElement('div'));
        place.addEventListener('dragover', (e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; });
        const dataTransfer = new DataTransfer();
        dataTransfer.items.add(new File(['x'], 'pezzo.stl', { type: '' }));
        // Chrome ignores this field on a transfer made by a script.
        Object.defineProperty(dataTransfer, 'dropEffect', { value: 'none', writable: true });
        place.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer }));
        place.remove();
        return dataTransfer.dropEffect;
      })()`),
      'copy',
    );
    // Time enough to draw it, had the chat taken it.
    await new Promise((done) => setTimeout(done, 500));
    assert.equal(await evaluate(`${shown}.alt.endsWith('altra.png')`), true);
    // What is no picture is said.
    const text = `new File(['x'], 'note.txt', { type: 'text/plain' })`;
    const broken = `new File(['x'], 'rotta.png', { type: 'image/png' })`;
    for (const file of [text, broken]) {
      await evaluate(give('drop', log, [file]));
      await until(`${note}.includes('Non riesco ad aprire')`);
      assert.equal(await evaluate(`!!${shown}`), true, 'the one chosen before stays');
    }
    assert.deepEqual([stored().length, asked.length], [0, 0]);
  }),
);

test('text wins over a picture that comes with it, and other fields keep their paste', { timeout: 180000 }, () =>
  onHome('it', async ({ evaluate, asked }) => {
    assert.equal(await evaluate(give('paste', box, [drawn()], 'A1\tB1')), false, 'left to the browser: text');
    assert.equal(await evaluate(give('paste', `document.querySelector('nerv-home header')`, [drawn()])), false);
    await new Promise((done) => setTimeout(done, 300));
    assert.equal(await evaluate(`!!${shown}`), false);
    assert.equal(asked.length, 0);
  }),
);

test('a large picture changes its format before its size, and a turned photo stands upright', { timeout: 180000 }, () =>
  onHome('it', async ({ evaluate, until, asked, stored, shot }) => {
    const sent = async (/** @type {string} */ file) => {
      const before = asked.length;
      await evaluate(give('paste', box, [file]));
      await until(`!!${shown}?.complete && !${chat}.querySelector('nerv-chat-picture [aria-busy]')`, 30000);
      const said = await evaluate(note);
      if (said) await shot('home-it-5-made-smaller');
      const files = stored();
      await evaluate(send);
      await until(`!${shown}`);
      for (let i = 0; i < 200 && asked.length === before; i++) await new Promise((done) => setTimeout(done, 50));
      const picture = stored().find((f) => !files.some((g) => g.equals(f)));
      assert.ok(picture, 'one more picture is stored');
      return { said, picture };
    };
    // Noise does not get smaller as a PNG: this one is over 5 MiB with few enough points.
    const heavy = await sent(drawn({ width: 1700, height: 1300, noise: true }));
    assert.equal(heavy.said, '');
    assert.equal(heavy.picture.readUInt16BE(0), 0xffd8, 'a JPEG now');
    assert.deepEqual(pictureSize(heavy.picture), { width: 1700, height: 1300 });
    assert.ok(heavy.picture.length <= MAX_PICTURE_BYTES);
    const wide = await sent(drawn({ width: 5000, height: 2500 }));
    assert.match(wide.said, /rimpicciolita.*ritaglia/);
    const size = pictureSize(wide.picture);
    assert.ok(size && size.width * size.height <= 10_000_000 && size.width > 4400);

    // A JPEG with its turn and invented hidden words in it, as a phone writes it.
    const hidden = [...Buffer.concat([Buffer.from([0xff, 0xe1, 0, exif(6).length + 2]), exif(6)])];
    const turned = `(async () => {
      const b = new Uint8Array(await (await ${drawn({ width: 300, height: 200, type: 'image/jpeg' })}).arrayBuffer());
      return new File([b.slice(0, 2), new Uint8Array(${JSON.stringify(hidden)}), b.slice(2)], 'foto.jpg', { type: 'image/jpeg' });
    })()`;
    const photo = await sent(turned);
    assert.deepEqual(pictureSize(photo.picture), { width: 200, height: 300 });
    assert.equal(jpegTurn(photo.picture), 1);
    for (const word of HIDDEN) assert.ok(!photo.picture.includes(word));
  }),
);

test('what NERV stores draws the same picture, for each of the three kinds', { timeout: 180000 }, () =>
  onHome('it', async ({ evaluate, until, stored, asked }) => {
    for (const type of ['image/png', 'image/jpeg', 'image/webp']) {
      const before = stored();
      const n = asked.length;
      await evaluate(`(async () => { window.given = await ${drawn({ type })}; })()`);
      await evaluate(give('paste', box, ['window.given']));
      await until(`!!${shown}`);
      await evaluate(send);
      for (let i = 0; i < 200 && asked.length === n; i++) await new Promise((done) => setTimeout(done, 50));
      const file = stored().find((f) => !before.some((g) => g.equals(f)));
      assert.ok(file, type);
      const same = await evaluate(`(async () => {
        const points = async (blob) => {
          const b = await createImageBitmap(blob);
          const c = new OffscreenCanvas(b.width, b.height); const p = c.getContext('2d'); p.drawImage(b, 0, 0);
          return p.getImageData(0, 0, b.width, b.height).data;
        };
        const [a, b] = [await points(window.given), await points(new Blob([new Uint8Array(${JSON.stringify([...file])})], { type: '${type}' }))];
        return a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) <= 1);
      })()`).catch((/** @type {Error} */ e) => String(e));
      assert.equal(same, true, type);
    }
    assert.ok(drawnJpeg().length > 0);
  }),
);

test('a picture that does not arrive is still there to send again', { timeout: 180000 }, () =>
  onHome('it', async ({ evaluate, until, asked, store }) => {
    const { pictures } = store;
    store.pictures = undefined;
    await evaluate(give('paste', box, [drawn()]));
    await until(`!!${shown}`);
    await evaluate(send);
    await until(`!!${shown} && !!${shown}.complete && ${SAID}.length >= 2`);
    assert.equal(asked.length, 0, 'the question does not go without its picture');
    store.pictures = pictures;
    await evaluate(
      `(${box}.value = 'Che cosa vedi qui?', ${box}.dispatchEvent(new Event('input', { bubbles: true })))`,
    );
    await evaluate(send);
    await until(`!${shown}`);
    for (let i = 0; i < 200 && !asked.length; i++) await new Promise((done) => setTimeout(done, 50));
    assert.ok(asked[0]?.picture);
  }),
);

test(
  'on a phone the button alone, nothing wider than the screen, and the floating chat takes one too',
  { timeout: 180000 },
  () =>
    onHome('it', async ({ page, evaluate, until, shot, origin, asked }) => {
      await page('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
      await page('Emulation.setTouchEmulationEnabled', { enabled: true });
      await until(`innerWidth === 390 && matchMedia('(pointer: coarse)').matches`);
      assert.equal(await evaluate(`getComputedStyle(${chat}.querySelector('.how')).display`), 'none');
      assert.equal(await evaluate(`${chat}.querySelector('nerv-chat-picture input[type=file]').accept`), 'image/*');
      await evaluate(`${button(WORDS.it.add)}.scrollIntoView({ block: 'center' })`);
      await shot('phone-it-1-start');
      await evaluate(give('paste', box, [drawn({ width: 1170, height: 2532 })]));
      await until(`!!${shown}?.complete`);
      await evaluate(`${shown}.scrollIntoView({ block: 'center' })`);
      assert.equal(await evaluate(`document.documentElement.scrollWidth <= innerWidth`), true);
      await shot('phone-it-2-chosen');

      await page('Emulation.setDeviceMetricsOverride', {
        width: 1280,
        height: 900,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await page('Emulation.setTouchEmulationEnabled', { enabled: false });
      await page('Page.navigate', { url: origin + '/full' });
      const floating = `document.querySelector('nerv-workshop-chat')`;
      const round = `[...document.querySelectorAll('nerv-workshop-chat button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent).trim() === 'Parla con Misato')`;
      await until(`!!${round}`, 30000);
      await evaluate(`${round}.click()`);
      const field = `${floating}.querySelector('.bx-composer-input')`;
      await until(`!!${field} && !!${floating}.querySelector('nerv-chat-picture')`);
      await evaluate(give('paste', field, [drawn()]));
      await until(`!!${floating}.querySelector('nerv-chat-picture img')`);
      assert.equal(await evaluate(`${field}.value`), WORDS.it.ask);
      await shot('floating-it-1-chosen');
      // Comms is on this page too: each chat takes what is given to it, and only its own box gets the question.
      const comms = `document.querySelector('nerv-comms-panel')`;
      const other = `${comms}.querySelector('.bx-composer-input')`;
      assert.equal(await evaluate(`${other}.value`), '');
      await evaluate(
        `[...${floating}.querySelectorAll('nerv-chat-picture button')].find((b) => b.textContent.trim() === 'Togli').click()`,
      );
      await until(`!${floating}.querySelector('nerv-chat-picture img')`);
      assert.equal(await evaluate(give('dragover', `${comms}.querySelector('bx-message-log')`, [drawn()])), true);
      await until(`!!${comms}.querySelector('nerv-chat-picture.dragging')`);
      assert.equal(await evaluate(`!!${floating}.querySelector('nerv-chat-picture.dragging')`), false);
      await evaluate(give('drop', `${comms}.querySelector('bx-message-log')`, [drawn({ name: 'comms.png' })]));
      await until(`${other}.value === ${JSON.stringify(WORDS.it.ask)}`);
      assert.equal(await evaluate(`${field}.value`), '');
      await evaluate(
        `[...${comms}.querySelectorAll('nerv-chat-picture button')].find((b) => b.textContent.trim() === 'Togli').click()`,
      );
      await until(`!${comms}.querySelector('nerv-chat-picture img')`);
      // With no field in focus the page's own chat takes a paste, once.
      await evaluate(give('paste', 'document.body', [drawn()]));
      await until(`${other}.value === ${JSON.stringify(WORDS.it.ask)}`);
      assert.equal(await evaluate(`${field}.value`), '');
      await evaluate(`(${field}.value = 'E qui?', ${field}.dispatchEvent(new Event('input', { bubbles: true })))`);
      await evaluate(AXE_SOURCE);
      assert.deepEqual(await evaluate(axeRun('nerv-workshop-chat')), { violations: [], undecided: [] });
      await evaluate(`${floating}.querySelector('form').requestSubmit()`);
      for (let i = 0; i < 200 && !asked.length; i++) await new Promise((done) => setTimeout(done, 50));
      assert.ok(asked[0]?.picture);
    }),
);
