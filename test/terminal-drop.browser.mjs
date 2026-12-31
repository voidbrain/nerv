// @ts-check
// F-174-T04, B-654: files and folders dropped from the Mac on a terminal, in Chrome (run `npm run build` first) with a stand-in terminal host:
// the path is pasted between marks, one of several is picked, and what cannot be pasted says why. Invented names only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { Terminals } from '../src/terminals.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun, textContrast } from './fixtures/axe.mjs';

const WORDS = {
  en: {
    pick: 'Which of these is plan.stl?',
    no: 'None of these',
    unsafe:
      'A path has a character that is invisible or could act as a key in a terminal (some emoji hide one), so it was not pasted.',
    plain: 'The program in this terminal does not take pasted text safely, so the path was not pasted.',
    none: "other.stl was not found. NERV looks in this terminal's folder, the repositories, the Desktop, Downloads and Documents, also when a cloud app keeps them, but not in hidden folders.",
    folder: (/** @type {string} */ x) => `Which of these is ${x}? Other folders may have the same name.`,
    unread:
      'NERV could not read ~/Desktop. On a Mac you allow it in System Settings, Privacy & Security, Files and Folders.',
    silent: 'No answer from ~/code/relay, so NERV did not look there.',
    asks: 'No answer from ~/Downloads, so NERV did not look there. macOS may be asking for your permission: answer its question, or allow it in System Settings, Privacy & Security, Files and Folders. Then drop it again.',
    files: 'Only files and folders can be dropped here.',
    closed: 'This terminal is not connected, so nothing was pasted.',
    busy: 'NERV is still looking for what you dropped before, so this was not taken. Drop it again afterwards.',
    many: 'Only the first 20 items were taken.',
  },
  it: {
    pick: 'Quale di questi è plan.stl?',
    no: 'Nessuno di questi',
    unsafe:
      'Un percorso contiene un carattere invisibile o che nel terminale potrebbe agire come un tasto (alcune emoji ne nascondono uno), quindi non è stato incollato.',
    plain:
      'Il programma in questo terminale non accetta testo incollato in modo sicuro, quindi il percorso non è stato incollato.',
    none: 'Non trovo other.stl. NERV cerca nella cartella di questo terminale, nei repository, nella Scrivania, in Download e in Documenti, anche se li tiene un’app cloud, ma non nelle cartelle nascoste.',
    folder: (/** @type {string} */ x) => `Quale di questi è ${x}? Altre cartelle possono avere lo stesso nome.`,
    unread:
      'NERV non ha potuto leggere ~/Desktop. Su un Mac si permette in Impostazioni di Sistema, Privacy e sicurezza, File e cartelle.',
    silent: 'Nessuna risposta da ~/code/relay: lì NERV non ha cercato.',
    asks: 'Nessuna risposta da ~/Downloads: lì NERV non ha cercato. Forse macOS sta chiedendo il tuo permesso: rispondi alla sua domanda, oppure permettilo in Impostazioni di Sistema, Privacy e sicurezza, File e cartelle. Poi lascialo qui di nuovo.',
    files: 'Qui si possono lasciare solo file e cartelle.',
    closed: 'Questo terminale non è collegato, quindi non è stato incollato nulla.',
    busy: 'NERV sta ancora cercando quello che hai lasciato prima, quindi questo non è stato preso. Lascialo di nuovo dopo.',
    many: 'Sono stati presi solo i primi 20 elementi.',
  },
};

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`files and folders dropped on a terminal (${language})`, { timeout: 120000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-drop-web-'));
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-drop-home-')));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const when = new Date('2026-12-01T10:00:00.250Z');
    const put = (/** @type {string} */ path) => {
      const at = join(home, path);
      mkdirSync(join(at, '..'), { recursive: true });
      writeFileSync(at, 'invented');
      utimesSync(at, when, when);
      return at;
    };
    const store = new Store(':memory:', undefined, { home });
    /** @type {string[]} */
    const typed = [];
    /** @type {(e: import('../src/terminals.ts').HostEvent) => void} */
    let say = () => {};
    let id = '';
    const terminals = new Terminals({
      folders: () => [{ id: 'home', label: '~', path: home }],
      record: { open: async () => 'sortie', close: async () => {} },
      guard: (command) => command,
      env: { SHELL: '/bin/sh', PATH: '/usr/bin:/bin' },
      startHost: (hear) => {
        say = hear;
        return {
          send: (m) => {
            if (m.type === 'input') typed.push(String(m.data));
            if (m.type !== 'open') return;
            id = m.id;
            queueMicrotask(() => {
              hear({ type: 'opened', id });
              hear({ type: 'data', id, data: Buffer.from('\x1b[?2004hready> ') });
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
    const words = WORDS[language];
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/coding#code=' + login.code });
        await until(`!!document.querySelector('[data-testid="tm-open"]')`, 30000);
        await evaluate(`document.querySelector('[data-testid="tm-open"] button').click()`);
        await until(`(document.querySelector('.xterm-rows')?.textContent ?? '').includes('ready>')`, 30000);
        await until(`!!document.activeElement?.closest('[data-testid="tm-screen"]')`, 10000);
        /** Chrome's own drop, with real files. */
        const dropAll = async (/** @type {string[]} */ files, /** @type {object[]} */ items = []) => {
          const at = await evaluate(`(() => {
            const r = document.querySelector('[data-testid="tm-screen"]').getBoundingClientRect();
            return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
          })()`);
          for (const type of ['dragEnter', 'dragOver', 'drop'])
            await page('Input.dispatchDragEvent', { type, ...at, data: { items, files, dragOperationsMask: 1 } });
        };
        const drop = (/** @type {string[]} */ ...files) => dropAll(files);
        const said = `document.querySelector('[data-testid="tm-drop"]').textContent.trim()`;
        const pasted = async (/** @type {number} */ n) => {
          for (let i = 0; i < 100 && typed.length < n; i++) await new Promise((done) => setTimeout(done, 50));
          return typed.slice(n - 1);
        };

        const first = put("Desktop/it's $(one).stl");
        const second = put('Downloads/caffè.stl');
        await drop(first, second);
        assert.deepEqual(
          await pasted(1),
          [`\x1b[200~'${home}/Desktop/it'\\''s $(one).stl' '${home}/Downloads/caffè.stl' \x1b[201~`],
          'both paths in one paste, quoted, with no Enter',
        );
        assert.equal(await evaluate(said), '');
        assert.equal(await evaluate('location.pathname'), '/coding', 'the browser did not open the file');

        // The same name, size and date twice: the owner picks.
        const plan = put('Desktop/plan.stl');
        put('Downloads/old/plan.stl');
        await drop(plan);
        const pick = `document.querySelector('[data-testid="tm-drop-pick"]')`;
        await until(`${pick}?.getAttribute('aria-label') === ${JSON.stringify(words.pick)}`, 10000);
        const buttons = `[...${pick}.querySelectorAll('button')]`;
        assert.deepEqual(await evaluate(`${buttons}.map((b) => b.textContent.trim())`), [
          '~/Desktop/plan.stl',
          '~/Downloads/old/plan.stl',
          words.no,
        ]);
        await evaluate(AXE_SOURCE);
        // The active window's frame lies over it, so axe cannot decide the contrast: it is measured here.
        const box = '[data-testid="tm-drop-pick"]';
        const measured = { [`${box} span`]: 'measured below', [`${box} button`]: 'measured below' };
        assert.deepEqual(await evaluate(axeRun(box, measured)), { violations: [], undecided: [] }, 'axe');
        assert.deepEqual(await evaluate(textContrast(`${box} :is(span, button)`)), [], 'contrast');
        assert.equal(typed.length, 1, 'nothing is pasted before the pick');
        await evaluate(`${buttons}[1].click()`);
        assert.deepEqual(await pasted(2), [`\x1b[200~'${home}/Downloads/old/plan.stl' \x1b[201~`]);
        await until(`!${pick}`, 5000);
        await drop(plan);
        await until(`!!${pick}`, 10000);
        await drop(first);
        await until(`${said} === ${JSON.stringify(words.busy)}`, 10000);
        await evaluate(`${pick}.querySelector('[data-testid="tm-drop-no"] button').click()`);
        await until(`!${pick}`, 5000);

        await drop(put('Desktop/x\x1b[201~\rtouch ran'));
        await until(`${said} === ${JSON.stringify(words.unsafe)}`, 10000);
        await drop(put('elsewhere/other.stl'));
        await until(`${said} === ${JSON.stringify(words.none)}`, 10000);
        // A link would take the browser away from the page.
        await dropAll([], [{ mimeType: 'text/uri-list', data: 'http://127.0.0.1:9/away' }]);
        await until(`${said} === ${JSON.stringify(words.files)}`, 10000);
        await new Promise((done) => setTimeout(done, 300));
        assert.equal(await evaluate('location.origin + location.pathname'), origin + '/coding', 'still on the page');
        chmodSync(join(home, 'Desktop'), 0);
        await drop(put('Downloads/second.stl'));
        await until(`${said} === ${JSON.stringify(words.unread)}`, 10000);
        assert.deepEqual((await pasted(3)).length, 1, 'found elsewhere it is pasted all the same');
        chmodSync(join(home, 'Desktop'), 0o700);
        // A folder that does not answer is said apart, without the advice for a protected one.
        await evaluate(`{
          const real = window.fetch;
          window.fetch = async (...asked) => {
            if (!String(asked[0]?.url ?? asked[0]).endsWith('/drop')) return real(...asked);
            window.fetch = real;
            const found = await (await real(...asked)).json();
            return Response.json({ ...found, silent: ['~/code/relay'] });
          };
        }`);
        await drop(put('Downloads/third.stl'));
        await until(`${said} === ${JSON.stringify(words.silent)}`, 10000);
        assert.equal((await pasted(4)).length, 1);
        // B-642: one that macOS protects may be waiting for the owner's answer.
        await evaluate(`{
          const real = window.fetch;
          window.fetch = async (...asked) => {
            if (!String(asked[0]?.url ?? asked[0]).endsWith('/drop')) return real(...asked);
            window.fetch = real;
            const found = await (await real(...asked)).json();
            return Response.json({ ...found, silent: ['~/Downloads'], asks: true });
          };
        }`);
        await drop(put('Desktop/fourth.stl'));
        await until(`${said} === ${JSON.stringify(words.asks)}`, 10000);
        assert.equal((await pasted(5)).length, 1);
        const many = Array.from({ length: 21 }, (_, i) => put(`Downloads/many/n${i}.stl`));
        await drop(...many);
        await until(`${said} === ${JSON.stringify(words.many)}`, 20000);
        assert.equal((await pasted(6))[0].split(home).length - 1, 20);
        // B-654: a folder and a file together, in their order; another folder with the same name holds something else.
        put("Desktop/it's plans/a.txt");
        put("Desktop/it's plans/sub/b.txt");
        put("Downloads/it's plans/c.txt");
        await drop(join(home, "Desktop/it's plans"), second);
        // Spotlight does not know a folder this new, so the owner is asked.
        await until(`${pick}?.getAttribute('aria-label') === ${JSON.stringify(words.folder("it's plans"))}`, 10000);
        assert.deepEqual(await evaluate(`${buttons}.map((b) => b.textContent.trim())`), [
          "~/Desktop/it's plans",
          words.no,
        ]);
        await evaluate(`${buttons}[0].click()`);
        assert.deepEqual(
          await pasted(7),
          [`\x1b[200~'${home}/Desktop/it'\\''s plans' '${home}/Downloads/caffè.stl' \x1b[201~`],
          'the folder and the file in one paste, with no Enter',
        );
        assert.equal(await evaluate(said), '');
        // Only its name tells an empty folder, so the owner is asked.
        mkdirSync(join(home, 'Downloads/empty'));
        await drop(join(home, 'Downloads/empty'));
        await until(`${pick}?.getAttribute('aria-label') === ${JSON.stringify(words.folder('empty'))}`, 10000);
        assert.deepEqual(await evaluate(`${buttons}.map((b) => b.textContent.trim())`), [
          '~/Downloads/empty',
          words.no,
        ]);
        await evaluate(`${buttons}[0].click()`);
        assert.deepEqual(await pasted(8), [`\x1b[200~'${home}/Downloads/empty' \x1b[201~`]);
        say({ type: 'data', id, data: Buffer.from('\x1b[?2004l\r\nold> ') });
        await until(`document.querySelector('.xterm-rows').textContent.includes('old>')`, 10000);
        await drop(first);
        await until(`${said} === ${JSON.stringify(words.plain)}`, 10000);
        assert.equal(typed.length, 8, 'none of the refused typed anything');

        // On a narrow page the terminal joins anew under its tab, and gets its marks back.
        say({ type: 'data', id, data: Buffer.from('\x1b[?2004h') });
        await page('Emulation.setDeviceMetricsOverride', {
          width: 390,
          height: 844,
          deviceScaleFactor: 1,
          mobile: false,
        });
        await until(`!!document.querySelector('nerv-terminals-panel [role="tab"]')`, 10000);
        await until(`(document.querySelector('.xterm-rows')?.textContent ?? '').includes('old>')`, 10000);
        await drop(plan);
        await until(`!!${pick}`, 10000);
        assert.ok(
          await evaluate(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`),
          'no sideways scroll at 390 px',
        );
        await evaluate(`${pick}.querySelector('[data-testid="tm-drop-no"] button').click()`);
        say({ type: 'exit', id, code: 0 });
        await until(`!!document.querySelector('[data-testid="tm-state"]')`, 10000);
        // The window is drawn anew once NERV's list says that the terminal ended: a word said just before that is gone.
        await drop(first);
        await until(`${said} === ${JSON.stringify(words.closed)}`, 4000).catch(() => drop(first));
        await until(`${said} === ${JSON.stringify(words.closed)}`, 10000);
        assert.equal(typed.length, 8);
        assert.deepEqual(errors, []);
      });
    } finally {
      await terminals.stop();
      await new Promise((done) => {
        server.close(() => done(undefined));
        server.closeAllConnections();
      });
      store.close();
      rmSync(root, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    }
  });
}
