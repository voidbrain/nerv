// @ts-check
// F-121-T13: the Print window in Chrome (run `npm run build` first): drop, choice of spool and count, refusal, the
// request it sends, axe and 390 px, in both languages. Invented models and spools only; no printer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';
import { browser, jsString } from './fixtures/browser.mjs';
import { homeService } from './fixtures/home.mjs';
import { asciiStl, boxTriangles, cubeStl, storedZip, threeMf } from './fixtures/print-meshes.ts';

const WORDS = {
  en: {
    size: 'It is 40 x 30 x 10 mm.',
    mini: 'made for the Bambu Lab A1 mini',
    kept: '4 walls',
    refused: 'The file cannot be read.',
    phrase: 'print stand.stl from misc, 2 copies in PLA from AMS spool 1',
    unread: 'cannot read the spools',
    count: 'Copies: 1 to 50.',
    check: 'no overhang past 45°',
    bed: 'fits the plate of the A1',
    loose: 'comes loose',
    viewer: ['Drag or use the arrow keys', 'Reset view'],
    no3d: 'cannot draw 3D',
    own: "The file's filament is TPU.",
    other: "PETG, the file's filament, is not among those NERV can use now",
    choose: 'Choose the filament.',
  },
  it: {
    size: 'Misura 40 x 30 x 10 mm.',
    mini: 'fatto per la Bambu Lab A1 mini',
    kept: '4 pareti',
    refused: 'Il file non si legge.',
    phrase: 'stampa stand.stl da misc, 2 copie in PLA dalla bobina AMS 1',
    unread: 'Non riesco a leggere le bobine',
    count: 'Copie: da 1 a 50.',
    check: 'nessuna sporgenza oltre 45°',
    bed: 'Sta sul piatto della A1',
    loose: 'si stacca',
    viewer: ['Trascina o usa i tasti freccia', 'Vista iniziale'],
    no3d: 'non può disegnare in 3D',
    own: 'Il filamento del file è TPU.',
    other: 'PETG, il filamento del file, non è tra quelli che NERV può usare ora',
    choose: 'Scegli il filamento.',
  },
};

const mini = (filament = 'PLA') => {
  const text = threeMf(boxTriangles([0, 0, 0], [40, 30, 10])).toString('utf8');
  return storedZip({
    '3D/3dmodel.model': text.slice(text.indexOf('<?xml'), text.indexOf('</model>') + '</model>'.length),
    'Metadata/project_settings.config': JSON.stringify({
      printer_model: 'Bambu Lab A1 mini',
      wall_loops: '4',
      filament_type: [filament],
    }),
  });
};
const at = (/** @type {string} */ id) => `document.querySelector('nerv-print-page [data-testid="${id}"]')`;
const drop = (/** @type {string} */ name, /** @type {Buffer} */ content) => `(() => {
  const bytes = Uint8Array.from(atob(${jsString(content.toString('base64'))}), (c) => c.charCodeAt(0));
  const data = new DataTransfer();
  data.items.add(new File([bytes], ${jsString(name)}));
  const zone = document.querySelector('nerv-print-page bx-file-drop > *');
  for (const type of ['dragenter', 'dragover', 'drop']) zone.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: data }));
})()`;

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`the Print window (${language}) @axe`, { timeout: 180000 }, () =>
    homeService(async ({ store, home, origin, code }) => {
      const w = WORDS[language];
      const spool = { slot: 1, material: 'PLA', text: { it: 'bobina AMS 1, PLA verde', en: 'AMS spool 1, green PLA' } };
      /** @type {{ printer: string, materials: string[], spools: { slot: number | string, material: string, text: { it: string, en: string } }[] }} */
      let choices = { printer: 'read', materials: ['TPU', 'PLA'], spools: [spool] };
      store.printChoices = async () => choices;
      /** @type {string[]} */
      const asked = [];
      store.chat = async (/** @type {string} */ message) => {
        asked.push(message);
        return { reply: 'Neutral answer: the card waits.' };
      };
      await browser(async ({ page, evaluate, until, errors, on }) => {
        const picture = async (/** @type {string} */ name) => {
          if (!process.env.PRINT_SHOTS) return;
          const { data } = await page('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
          mkdirSync(process.env.PRINT_SHOTS, { recursive: true });
          writeFileSync(join(process.env.PRINT_SHOTS, `print-${language}-${name}.png`), Buffer.from(data, 'base64'));
        };
        /** @type {string[]} */
        const refusedByRules = [];
        on('Log.entryAdded', (/** @type {any} */ e) => {
          if (/Content Security Policy/.test(e.entry.text)) refusedByRules.push(e.entry.text);
        });
        await page('Log.enable');
        await page('Page.navigate', { url: origin + '/#code=' + (await code()) });
        await until(`!!document.querySelector('nerv-home a[href="/print"]')`, 30000);
        await evaluate(`document.querySelector('nerv-home a[href="/print"]').click()`);
        await until(
          `location.pathname === '/print' && !!document.querySelector('nerv-print-page bx-file-drop')`,
          20000,
        );

        // A normal button beside the drop zone opens the file chooser; the keyboard reaches it.
        assert.ok(
          await evaluate(
            `(() => { const b = document.querySelector('nerv-print-page bx-file-drop button'); b?.focus(); return !!b && b.tabIndex === 0 && document.activeElement === b; })()`,
          ),
        );
        const enter = async () => {
          for (const type of ['rawKeyDown', 'char', 'keyUp'])
            await page('Input.dispatchKeyEvent', {
              type,
              key: 'Enter',
              code: 'Enter',
              windowsVirtualKeyCode: 13,
              ...(type === 'char' ? { text: '\r' } : {}),
            });
        };
        await page('Page.setInterceptFileChooserDialog', { enabled: true });
        /** @type {unknown[]} */
        const choosers = [];
        on('Page.fileChooserOpened', (/** @type {unknown} */ e) => choosers.push(e));
        await enter();
        for (let i = 0; !choosers.length && i < 50; i += 1) await new Promise((done) => setTimeout(done, 100));
        assert.equal(choosers.length, 1, 'Enter on the button opens the file chooser');

        // Too small to hold on the plate: said before anything is sliced, and there is no Print button.
        await evaluate(drop('speck.stl', Buffer.from(asciiStl('speck', boxTriangles([0, 0, 0], [2, 2, 2])))));
        await until(`${at('pr-check')}?.textContent.includes(${jsString(w.loose)})`, 20000);
        assert.equal(await evaluate(`!!${at('pr-print')}`), false);

        // Refused: why, in one sentence, and nothing is kept.
        await evaluate(drop('stand.3mf', Buffer.from('not a zip')));
        await until(`${at('pr-refused')}?.textContent.includes(${jsString(w.refused)})`, 20000);
        assert.equal(await evaluate(`!!${at('pr-print')}`), false);

        await evaluate(drop('Stand.3mf', mini()));
        await until(`${at('pr-about')}?.textContent.includes(${jsString(w.size)})`, 20000);
        for (const words of [w.mini, w.kept, w.bed, 'stand.stl'])
          assert.ok(await evaluate(`${at('pr-about')}.textContent.includes(${jsString(words)})`), words);
        assert.equal(await evaluate(`!!${at('pr-refused')}`), false);
        assert.deepEqual(readdirSync(join(home, 'prints', 'misc')).sort(), ['.dropped.json', 'speck.stl', 'stand.stl']);
        assert.ok(await evaluate(`${at('pr-check')}.textContent.includes(${jsString(w.check)})`));
        // Drawn, or said that this browser has no 3D: never a blank picture.
        await until(
          `(() => { const v = document.querySelector('nerv-print-page bx-model-viewer'); return !!v && !v.querySelector('[aria-busy="true"]') && v.getAttribute('aria-busy') !== 'true'; })()`,
          30000,
        );
        // Its own words in the owner's language: the help line, the button and, without WebGL, why nothing is drawn.
        const viewer = await evaluate(`document.querySelector('nerv-print-page bx-model-viewer').textContent`);
        for (const words of w.viewer) assert.ok(viewer.includes(words), `${words}: ${viewer}`);
        const not = await evaluate(
          `document.querySelector('nerv-print-page bx-model-viewer [role="alert"]')?.textContent ?? null`,
        );
        if (not !== null) assert.ok(not.includes(w.no3d), not);
        assert.deepEqual(refusedByRules, []);

        // The spools the printer reports; a count out of range sends nothing.
        await until(`${at('pr-material')}?.textContent.includes(${jsString(spool.text[language])})`, 15000);
        const count = async (/** @type {string} */ value) => {
          await evaluate(`(() => { const i = ${at('pr-count')}.querySelector('input'); i.focus(); i.select(); })()`);
          await page('Input.insertText', { text: value });
        };
        const press = `(${at('pr-print')}.querySelector('button') ?? ${at('pr-print')}).click()`;
        await count('51');
        await evaluate(press);
        await until(`document.querySelector('nerv-print-page').textContent.includes(${jsString(w.count)})`);
        assert.deepEqual(asked, []);

        // The same way as the chat: one request, its answer in the chat beside, the card in Needs you.
        await count('2');
        await enter();
        await until(
          `document.querySelector('nerv-print-page nerv-home-chat').textContent.includes('Neutral answer')`,
          20000,
        );
        assert.deepEqual(asked, [w.phrase]);
        assert.ok(await evaluate(`!!document.querySelector('nerv-print-page nerv-home-needs')`));

        for (const width of [1280, 390]) {
          await page('Emulation.setDeviceMetricsOverride', {
            width,
            height: 900,
            deviceScaleFactor: 1,
            mobile: width < 500,
          });
          await until(`innerWidth === ${width}`);
          assert.ok(
            await evaluate('document.documentElement.scrollWidth <= innerWidth'),
            `no sideways scroll at ${width}`,
          );
          for (const mode of ['dark', 'light']) {
            await page('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: mode }] });
            await evaluate(AXE_SOURCE);
            assert.deepEqual(
              await evaluate(axeRun('nerv-print-page')),
              { violations: [], undecided: [] },
              `axe ${width} ${mode}`,
            );
            await picture(`${width}-${mode}`);
          }
        }

        // The filament written in the file is chosen, wherever its spool stands in the list.
        choices = {
          printer: 'read',
          materials: ['TPU', 'PLA'],
          spools: [
            spool,
            {
              slot: 'external',
              material: 'TPU',
              text: { it: 'bobina esterna, TPU nero', en: 'external spool, black TPU' },
            },
          ],
        };
        const select = `${at('pr-material')}.querySelector('select')`;
        const picked = `${select}?.selectedOptions[0]?.textContent.trim()`;
        await page('Page.reload', {});
        await until(`!!document.querySelector('nerv-print-page bx-file-drop')`, 20000);
        await evaluate(drop('soft.3mf', mini('TPU')));
        await until(`${at('pr-material')} && ${picked} === ${jsString(choices.spools[1].text[language])}`, 20000);
        assert.ok(await evaluate(`${at('pr-about')}.textContent.includes(${jsString(w.own)})`));
        assert.equal(await evaluate(`!!${at('pr-other')}`), false);

        // One that is not offered is said and never replaced: nothing is chosen, and nothing is sent until the owner does.
        await evaluate(drop('hard.3mf', mini('PETG')));
        await until(`${at('pr-other')}?.textContent.includes(${jsString(w.other)})`, 20000);
        await until(`${select}?.value === ''`);
        const sent = asked.length;
        await evaluate(press);
        // Once in the list's own first line, once as the field's error.
        await until(
          `document.querySelector('nerv-print-page form').textContent.split(${jsString(w.choose)}).length === 3`,
        );
        assert.equal(asked.length, sent);
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(axeRun('nerv-print-page')), { violations: [], undecided: [] });
        await picture('other');
        await evaluate(
          `(() => { const s = ${select}; s.value = '0'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`,
        );
        await evaluate(press);
        for (let i = 0; asked.length === sent && i < 100; i += 1) await new Promise((done) => setTimeout(done, 100));
        assert.match(asked.at(-1) ?? '', /hard\.stl .* (?:in PLA dalla bobina AMS 1|in PLA from AMS spool 1)$/);

        // The printer is off: said, and the materials of the profiles are offered.
        choices = { printer: 'unread', materials: ['TPU', 'PLA'], spools: [] };
        await page('Page.reload', {});
        await until(`!!document.querySelector('nerv-print-page bx-file-drop')`, 20000);
        await evaluate(drop('clip.stl', Buffer.from(cubeStl())));
        await until(`document.querySelector('nerv-print-page').textContent.includes(${jsString(w.unread)})`, 20000);
        assert.ok(await evaluate(`${at('pr-material')}.textContent.includes('TPU')`));
        assert.deepEqual(errors, [], 'no page errors');
      });
    }, language),
  );
}
