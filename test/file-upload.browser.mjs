// @ts-check
// F-174-T67: uploading files into folders of the Files window, in Chrome (run `npm run build` first): dragging over a
// writable or read-only folder, progress in words, multiple files, folder refusal, overwrite prompt, keyboard file
// chooser, existing drags kept intact, axe and 390 px. Invented names only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { recordFileSave } from '../src/file-ledger.ts';
import { filesApart } from '../src/files.ts';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';
import { Terminals } from '../src/terminals.ts';
import { AXE_SOURCE, axeRun, textContrast } from './fixtures/axe.mjs';
import { browser } from './fixtures/browser.mjs';
import { dragWithMouse } from './fixtures/drag.mjs';

const WORDS = {
  en: {
    intoDocs: 'Upload into docs',
    readOnlyRelay: 'relay is read-only: nothing uploads here.',
    uploadingNote: 'Uploading note.txt…',
    uploadedNote: 'Uploaded note.txt into docs.',
    uploadedTwo: 'Uploaded 2 files into docs.',
    folderRefused: 'Only files can be uploaded here, not folders.',
    replaceNote: 'note.txt already exists here. Replace it?',
    replaceRun: 'go.sh already exists here and can be run. Replace it? The new file can be run too.',
    keptRun: 'Kept go.sh as it was.',
    tools:
      'Uploaded note.txt into .husky. Tools run what is in this file by themselves: a change counts at once, with no further question.',
    turned: 'aexe.txt is not a plain file name, so it was not uploaded.',
    keptNote: 'Kept note.txt as it was.',
    uploadDocs: 'Upload files · docs',
    uploadedPicked: 'Uploaded picked.txt into docs.',
  },
  it: {
    intoDocs: 'Carica in docs',
    readOnlyRelay: 'relay è in sola lettura: qui non si carica nulla.',
    uploadingNote: 'Carico note.txt…',
    uploadedNote: 'Caricato note.txt in docs.',
    uploadedTwo: 'Caricati 2 file in docs.',
    folderRefused: 'Qui si possono caricare solo file, non cartelle.',
    replaceNote: 'note.txt esiste già qui. Sostituirlo?',
    replaceRun: 'go.sh esiste già qui ed è un file che si può eseguire. Sostituirlo? Anche il nuovo si potrà eseguire.',
    keptRun: 'go.sh lasciato com’è.',
    tools:
      'Caricato note.txt in .husky. Gli strumenti eseguono da soli quello che c’è in questo file: una modifica vale subito, senza altre domande.',
    turned: 'Il nome aexe.txt non è un nome semplice, quindi non è stato caricato.',
    keptNote: 'note.txt lasciato com’è.',
    uploadDocs: 'Carica file · docs',
    uploadedPicked: 'Caricato picked.txt in docs.',
  },
};

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`uploading files in the Files window (${language}) @axe`, { timeout: 120000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-upload-web-'));
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-upload-home-')));
    const srcDir = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-upload-src-')));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const put = (/** @type {string} */ path, text = 'invented\n') => {
      const at = join(home, path);
      mkdirSync(join(at, '..'), { recursive: true });
      writeFileSync(at, text);
      return at;
    };
    const makeSource = (/** @type {string} */ name, /** @type {string} */ text) => {
      const at = join(srcDir, name);
      writeFileSync(at, text);
      return at;
    };
    put('code/relay/README.md', '# Relay\n');
    put('code/relay.worktrees/due-days/docs/intro.md', 'intro\n');
    chmodSync(put('code/relay.worktrees/due-days/docs/go.sh', 'echo\n'), 0o755);
    put('code/relay.worktrees/due-days/.husky/pre-push', 'true\n');
    const deskFile = put('Desktop/plan.stl', 'solid invented\n');
    const noteV1 = makeSource('note.txt', 'first version\n');
    const oneFile = makeSource('one.txt', 'one\n');
    const twoFile = makeSource('two.txt', 'two\n');
    const goFile = makeSource('go.sh', 'echo new\n');
    const turnedFile = makeSource('a\u202eexe.txt', 'x\n');
    const pickedFile = makeSource('picked.txt', 'from chooser\n');

    const relay = join(home, 'code/relay');
    const fix = join(home, 'code/relay.worktrees/due-days');
    const docsDir = join(fix, 'docs');
    const folders = [
      { id: 'home', label: '~', path: home },
      { id: 'relay/due-days', label: 'relay · due-days', path: fix, repo: relay },
      { id: 'relay', label: 'relay', path: relay, readOnly: /** @type {const} */ (true) },
    ];
    const files = () => ({ home, projects: folders.slice(1), denied: [join(home, '.nerv'), join(home, '.nerv-app')] });
    const store = new Store(':memory:', undefined, { home });
    /** @type {string[]} */
    const order = [];
    /** @type {Map<string, string>} */
    const typed = new Map();
    const terminals = new Terminals({
      folders: () => folders,
      find: (asked, what) => /** @type {Promise<string>} */ (filesApart(what, files(), asked)),
      record: { open: async () => 'sortie', close: async () => {} },
      layouts: { read: async () => [], save: async () => {} },
      guard: (command) => command,
      env: { SHELL: '/bin/sh', PATH: '/usr/bin:/bin' },
      startHost: (hear) => ({
        send: (m) => {
          if (m.type === 'input') typed.set(m.id, (typed.get(m.id) ?? '') + String(m.data));
          if (m.type !== 'open') return;
          order.push(m.id);
          queueMicrotask(() => {
            hear({ type: 'opened', id: m.id });
            hear({ type: 'data', id: m.id, data: Buffer.from('\x1b[?2004hready> ') });
          });
        },
        stop: async () => hear({ type: 'gone' }),
      }),
    });
    const token = 'k'.repeat(32);
    const server = makeServer(store, token, {
      webRoot: root,
      language,
      timeZone: 'Europe/Rome',
      terminals,
      files,
      fileSaves: { record: async (use) => recordFileSave(store.ledger, use) },
    });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const words = WORDS[language];
    try {
      await browser(async ({ page, on, evaluate, until, errors }) => {
        await page('DOM.enable');
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/coding#code=' + login.code });
        await until(`!!document.querySelector('[data-testid="tm-files"] button')`, 30000);
        await evaluate(`document.querySelector('[data-testid="tm-files"] button').click()`);

        const rows = `[...document.querySelectorAll('[data-testid="fw-tree"] [role="treeitem"]')]`;
        const named = (/** @type {string} */ name) =>
          `${rows}.find((r) => r.querySelector('.bx-sr-only').textContent === ${JSON.stringify(name)})`;
        const press = async (/** @type {string} */ name) => {
          await until(`!!${named(name)}`, 10000);
          await evaluate(`${named(name)}.click()`);
        };
        const centerOf = (/** @type {string} */ expr) =>
          evaluate(`(() => {
            const r = ${expr}.getBoundingClientRect();
            return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
          })()`);
        const dragOverRow = async (/** @type {string} */ name, /** @type {string[]} */ filePaths) => {
          const at = await centerOf(named(name));
          const data = { items: [], files: filePaths, dragOperationsMask: 1 };
          for (const type of ['dragEnter', 'dragOver']) await page('Input.dispatchDragEvent', { type, ...at, data });
          return at;
        };
        const dropOnRow = async (/** @type {string} */ name, /** @type {string[]} */ filePaths) => {
          const at = await dragOverRow(name, filePaths);
          await page('Input.dispatchDragEvent', {
            type: 'drop',
            ...at,
            data: { items: [], files: filePaths, dragOperationsMask: 1 },
          });
        };
        const noteText = `(document.querySelector('[data-testid="fw-note"]')?.textContent.trim() ?? '')`;
        const hintText = `(document.querySelector('[data-testid="fw-drop-hint"]')?.textContent.trim() ?? '')`;

        await press('relay · due-days');
        await until(`!!${named('docs')}`, 10000);

        // Dragging over a writable folder marks it and names it; dropping shows progress then refreshes the list.
        await dragOverRow('docs', [noteV1]);
        await until(`${hintText} === ${JSON.stringify(words.intoDocs)}`, 10000);
        assert.equal(await evaluate(`${named('docs')}.getAttribute('data-drop-target')`), 'upload');

        /** @type {string | null} */
        let pausedId = null;
        on('Fetch.requestPaused', ({ requestId }) => {
          pausedId = requestId;
        });
        await page('Fetch.enable', { patterns: [{ urlPattern: '*/api/files/upload' }] });
        const docsPoint = await centerOf(named('docs'));
        await page('Input.dispatchDragEvent', {
          type: 'drop',
          ...docsPoint,
          data: { items: [], files: [noteV1], dragOperationsMask: 1 },
        });
        await until(`${noteText} === ${JSON.stringify(words.uploadingNote)}`, 10000);
        for (let i = 0; i < 100 && !pausedId; i++) await new Promise((done) => setTimeout(done, 20));
        assert.ok(pausedId, 'upload request reached the server');
        await page('Fetch.continueRequest', { requestId: pausedId });
        await page('Fetch.disable');

        await until(`${noteText} === ${JSON.stringify(words.uploadedNote)}`, 10000);
        await until(`!!${named('note.txt')}`, 10000);
        assert.equal(readFileSync(join(docsDir, 'note.txt'), 'utf8'), 'first version\n');

        // Multiple files go one after another.
        await dropOnRow('docs', [oneFile, twoFile]);
        await until(`${noteText} === ${JSON.stringify(words.uploadedTwo)}`, 15000);
        await until(`!!${named('one.txt')} && !!${named('two.txt')}`, 10000);
        assert.equal(readFileSync(join(docsDir, 'one.txt'), 'utf8'), 'one\n');
        assert.equal(readFileSync(join(docsDir, 'two.txt'), 'utf8'), 'two\n');

        // Dropping a folder is refused in words.
        await dropOnRow('docs', [join(home, 'Desktop')]);
        await until(`${noteText} === ${JSON.stringify(words.folderRefused)}`, 10000);
        assert.equal(existsSync(join(docsDir, 'Desktop')), false);

        // Read-only folder says so while dragging and takes nothing on drop.
        await dragOverRow('relay', [noteV1]);
        await until(`${hintText} === ${JSON.stringify(words.readOnlyRelay)}`, 10000);
        assert.equal(await evaluate(`${named('relay')}.getAttribute('data-drop-target')`), 'readonly');
        // The browser itself gives no drop where the page allows none.
        const uploads = `performance.getEntriesByType('resource').filter((e) => e.name.endsWith('files/upload')).length`;
        const before = await evaluate(uploads);
        await dropOnRow('relay', [noteV1]);
        await new Promise((done) => setTimeout(done, 500));
        assert.equal(await evaluate(uploads), before, 'nothing is sent');
        assert.equal(existsSync(join(relay, 'note.txt')), false);

        // Existing name asks before replacing; Keep keeps old bytes, Replace overwrites with new bytes.
        writeFileSync(noteV1, 'second version\n');
        await dropOnRow('docs', [noteV1]);
        const replaceAsk = `(document.querySelector('[data-testid="fw-replace"]')?.textContent.trim() ?? '')`;
        await until(`${replaceAsk} === ${JSON.stringify(words.replaceNote)}`, 10000);
        assert.equal(readFileSync(join(docsDir, 'note.txt'), 'utf8'), 'first version\n');

        // Axe and contrast while the replace question is open.
        await evaluate(AXE_SOURCE);
        // The window floats over the page, where axe cannot decide on a colour: nothing lies over its texts, which are
        // then measured.
        const covered = `[...document.querySelectorAll('nerv-files-window :is(.bx-ft-name, .note:not(:empty), button)')]
          .filter((e) => {
            const b = e.getBoundingClientRect();
            const top = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2);
            return !top || !(e.contains(top) || top.contains(e));
          }).map((e) => e.textContent.trim())`;
        assert.deepEqual(await evaluate(covered), [], 'nothing lies over the window');
        const floating = { 'nerv-files-window': 'checked above, and measured below' };
        assert.deepEqual(await evaluate(axeRun('nerv-files-window', floating)), { violations: [], undecided: [] });
        assert.deepEqual(await evaluate(textContrast('nerv-files-window')), []);

        await evaluate(`document.querySelector('[data-testid="fw-replace-no"] button').click()`);
        await until(`${noteText} === ${JSON.stringify(words.keptNote)}`, 10000);
        assert.equal(readFileSync(join(docsDir, 'note.txt'), 'utf8'), 'first version\n');

        await dropOnRow('docs', [noteV1]);
        await until(`${replaceAsk} === ${JSON.stringify(words.replaceNote)}`, 10000);
        await evaluate(`document.querySelector('[data-testid="fw-replace-yes"] button').click()`);
        await until(`${noteText} === ${JSON.stringify(words.uploadedNote)}`, 10000);
        assert.equal(readFileSync(join(docsDir, 'note.txt'), 'utf8'), 'second version\n');

        // A file that runs is said so before it is replaced; where tools run what they find, so is that.
        await dropOnRow('docs', [goFile]);
        await until(`${replaceAsk} === ${JSON.stringify(words.replaceRun)}`, 10000);
        await evaluate(`document.querySelector('[data-testid="fw-replace-no"] button').click()`);
        await until(`${noteText} === ${JSON.stringify(words.keptRun)}`, 10000);
        assert.equal(readFileSync(join(docsDir, 'go.sh'), 'utf8'), 'echo\n');
        await dropOnRow('.husky', [noteV1]);
        await until(`${noteText} === ${JSON.stringify(words.tools)}`, 10000);
        // A name that turns the reading direction is refused, and not shown turned.
        await dropOnRow('docs', [turnedFile]);
        await until(`${noteText} === ${JSON.stringify(words.turned)}`, 10000);

        // Upload without dragging: button in folder controls disabled on read-only, works via file chooser on docs.
        await evaluate(`${named('relay')}.focus()`);
        await until(`document.querySelector('[data-testid="fw-upload"] button').disabled === true`, 10000);
        await evaluate(`${named('docs')}.focus()`);
        const uploadBtn = `document.querySelector('[data-testid="fw-upload"] button')`;
        await until(
          `${uploadBtn}.disabled === false && ${uploadBtn}.textContent.trim() === ${JSON.stringify(words.uploadDocs)}`,
          10000,
        );
        const doc = await page('DOM.getDocument', { depth: -1 });
        const inputNode = await page('DOM.querySelector', {
          nodeId: doc.root.nodeId,
          selector: '[data-testid="fw-upload"] input[type="file"]',
        });
        assert.ok(inputNode.nodeId, 'hidden file input exists inside bx-file-button');
        assert.equal(
          await evaluate(`document.querySelector('[data-testid="fw-upload"] input').getClientRects().length`),
          0,
          'only the button shows',
        );
        await page('DOM.setFileInputFiles', { nodeId: inputNode.nodeId, files: [pickedFile] });
        await until(`${noteText} === ${JSON.stringify(words.uploadedPicked)}`, 10000);
        await until(`!!${named('picked.txt')}`, 10000);
        assert.equal(readFileSync(join(docsDir, 'picked.txt'), 'utf8'), 'from chooser\n');

        // Existing drags and drops stay intact: viewer drop uploads nothing, internal drag pastes to terminal.
        await press('intro.md');
        await until(`!!document.querySelector('nerv-file-window')`, 15000);
        const viewerNotTaken = await evaluate(`(() => {
          const dt = new DataTransfer();
          dt.items.add(new File(['viewer drop'], 'viewer-only.txt', { type: 'text/plain' }));
          const ev = new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt });
          document.querySelector('nerv-file-window').dispatchEvent(ev);
          return !ev.defaultPrevented;
        })()`);
        assert.equal(viewerNotTaken, true, 'viewer drop stays unhandled by the Files window');
        assert.equal(existsSync(join(docsDir, 'viewer-only.txt')), false);

        await evaluate(`document.querySelector('[data-testid="tm-open"] button').click()`);
        await until(`(document.querySelector('.xterm-rows')?.textContent ?? '').includes('ready>')`, 30000);
        await press('Desktop');
        await until(`!!${named('plan.stl')}`, 10000);
        const termId = /** @type {string} */ (order.at(-1));
        const screen = `document.querySelector('.bx-wl-window[data-window-id="${termId}"] [data-testid="tm-screen"]')`;
        await dragWithMouse({ page, on, evaluate }, named('plan.stl'), screen);
        const expectedPaste = `\x1b[200~'${deskFile}' \x1b[201~`;
        for (let i = 0; i < 100 && typed.get(termId) !== expectedPaste; i++)
          await new Promise((done) => setTimeout(done, 50));
        assert.equal(typed.get(termId), expectedPaste);

        // 390 px phone layout: no horizontal overflow, passes axe.
        await page('Emulation.setDeviceMetricsOverride', {
          width: 390,
          height: 844,
          deviceScaleFactor: 1,
          mobile: false,
        });
        // B-656: until the windows stand in tabs they float over the page, and the first tab there is the viewer's own.
        await until(
          `!!document.querySelector('nerv-files-window') && !document.querySelector('.bx-wl-over-page')`,
          10000,
        );
        await until(`!!document.querySelector('nerv-terminals-panel [role="tab"]')`, 10000);
        await evaluate(`document.querySelector('nerv-terminals-panel [role="tab"]').click()`);
        await until(`!!document.querySelector('[data-testid="fw-upload"]')`, 10000);
        assert.ok(
          await evaluate(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`),
          'no horizontal overflow at 390 px',
        );
        assert.deepEqual(await evaluate(axeRun('nerv-files-window')), { violations: [], undecided: [] });
        assert.deepEqual(await evaluate(textContrast('nerv-files-window')), []);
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
      rmSync(srcDir, { recursive: true, force: true });
    }
  });
}
