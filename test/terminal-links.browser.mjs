// @ts-check
// B-647-T06: a path or a web address in a terminal opens with a press, in Chrome (run `npm run build` first) with a
// stand-in terminal host: as an agent prints it, wrapped, on a whole screen of its own that took the mouse, by keyboard
// and on a phone; Markdown, HTML and pictures show as what they are, and an HTML page can do nothing. Invented text only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createSocket } from 'node:dgram';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { filesApart } from '../src/files.ts';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';
import { Terminals } from '../src/terminals.ts';
import { AXE_SOURCE, axeRun, textContrast } from './fixtures/axe.mjs';
import { browser } from './fixtures/browser.mjs';

const PICTURES = process.env.NERV_PICTURES;
const mac = process.platform === 'darwin';
/** Cmd on a Mac, Ctrl elsewhere, as the protocol counts them. */
const KEY = mac ? 4 : 2;
const WORDS = {
  en: {
    links: 'Links',
    page: 'Page',
    text: 'Text',
    none: 'There is no path or address on the screen.',
    closed: (/** @type {string} */ x) =>
      `NERV does not show ${x}: it is outside the folders it may show, or it may hold keys.`,
    gone: (/** @type {string} */ x) => `${x} is not there, or not any more.`,
    kind: 'NERV does not open this kind of address: javascript:alert(1)',
    apart: 'Shown without its scripts, so that it reaches neither the network nor NERV: what they draw is missing.',
  },
  it: {
    links: 'Link',
    page: 'Pagina',
    text: 'Testo',
    none: 'Sullo schermo non c’è nessun percorso o indirizzo.',
    closed: (/** @type {string} */ x) =>
      `NERV non mostra ${x}: è fuori dalle cartelle che può mostrare, o può contenere chiavi.`,
    gone: (/** @type {string} */ x) => `${x} non c’è, o non più.`,
    kind: 'NERV non apre questo tipo di indirizzo: javascript:alert(1)',
    apart: 'Mostrata senza i suoi script, così non raggiunge né la rete né NERV: quello che disegnano manca.',
  },
};
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

/**
 * NERV with a stand-in shell that keeps what it is sent, and one page of it.
 * @param {'en' | 'it'} language
 * @param {(on: any) => Promise<void>} work
 */
async function withPage(language, work) {
  const root = mkdtempSync(join(tmpdir(), 'nerv-links-web-'));
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-links-')));
  cpSync(resolve('dist/web/browser'), root, { recursive: true });
  const relay = join(home, 'code/relay');
  const put = (/** @type {string} */ path, /** @type {string | Buffer} */ text) => {
    mkdirSync(join(home, path, '..'), { recursive: true });
    writeFileSync(join(home, path), text);
  };
  put(
    'code/relay/docs/plan.md',
    '# The plan\n\n- **Due** days\n\n[Notes](../notes/due%20day.md#L3), [closed](../../../.ssh/config), [bad](javascript:alert(1)), [site](https://example.org/site), [second](#the-second-part)\n\n<img src=x onerror="window.broken=1"><script>window.broken=1</script>\n\n| Day | What |\n| --- | --- |\n| Mon | Relay |\n' +
      '\nMore.\n'.repeat(60) +
      '\n## The second part\n',
  );
  put('code/relay/notes/due day.md', '# Due\n\ntwo\n\nthree\n');
  put('code/relay/docs/shot.png', PNG);
  put('.ssh/config', 'invented');
  /** What reached a server that is not NERV's. @type {string[]} */
  const outside = [];
  const other = createServer((req, res) => {
    outside.push(req.url ?? '');
    res.end('ok');
  });
  await new Promise((done) => other.listen(0, '127.0.0.1', () => done(undefined)));
  const away = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (other.address()).port}`;
  // WebRTC sends without asking a page's policy (found by a security review), so a page runs no script.
  const udp = createSocket('udp4', () => outside.push('udp'));
  await new Promise((done) => udp.bind(0, '127.0.0.1', () => done(undefined)));
  const udpPort = udp.address().port;
  put(
    'code/previews/rules-map/index.html',
    `<!doctype html><title>Rules</title><style>h1{color:rgb(1,2,3)}</style><h1>Rules map</h1>
<meta http-equiv="refresh" content="1;url=${away}/refresh"><a id="go" href="${away}/link" ping="${away}/ping">Go</a>
<img src="${away}/picture"><link rel="stylesheet" href="${away}/style"><link rel="preconnect" href="${away}">
<iframe src="${away}/frame"></iframe><form action="${away}/form"><input name="a"></form>
<script src="${away}/script"></script>
<script>
parent.postMessage({ ran: true }, '*');
new RTCPeerConnection({ iceServers: [{ urls: 'stun:127.0.0.1:${udpPort}' }] }).createDataChannel('x');
fetch('${away}/fetch', { mode: 'no-cors' });
</script>`,
  );
  const store = new Store(':memory:', undefined, { home });
  const files = () => ({
    home,
    projects: [{ id: 'relay', label: 'relay', path: relay }],
    denied: [join(home, '.nerv')],
  });
  /** @type {(e: import('../src/terminals.ts').HostEvent) => void} */
  let hear = () => {};
  /** @type {string[]} */
  const typed = [];
  const terminals = new Terminals({
    folders: () => [
      { id: 'home', label: '~', path: home },
      { id: 'relay', label: 'relay', path: relay },
    ],
    find: (asked, what) => /** @type {Promise<string>} */ (filesApart(what, files(), asked)),
    record: { open: async () => 'sortie', close: async () => {} },
    layouts: (() => {
      /** @type {import('../src/terminal-view.ts').SavedWindow[]} */
      let kept = [];
      return {
        read: async () => kept,
        save: async (/** @type {string} */ _device, /** @type {typeof kept} */ windows) => void (kept = windows),
      };
    })(),
    guard: (command) => command,
    env: { SHELL: '/bin/sh', PATH: '/usr/bin:/bin' },
    startHost: (heard) => {
      hear = heard;
      return {
        send: (m) => {
          if (m.type === 'endAll') return;
          const { id } = m;
          queueMicrotask(() => {
            if (m.type === 'open') {
              hear({ type: 'opened', id });
              hear({ type: 'data', id, data: Buffer.from('ready> \r\n') });
            } else if (m.type === 'input') typed.push(String(m.data));
            else if (m.type === 'close') hear({ type: 'exit', id, code: 0 });
          });
        },
        stop: async () => hear({ type: 'gone' }),
      };
    },
  });
  const token = 'k'.repeat(32);
  const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome', terminals, files });
  await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
  const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
  const code = async () =>
    (
      await (
        await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
      ).json()
    ).code;
  try {
    await browser(async (on) => {
      const { page, evaluate, until } = on;
      const id = async () => /** @type {string} */ ((await terminals.list()).terminals[0]?.id);
      const say = async (/** @type {string} */ text) => hear({ type: 'data', id: await id(), data: Buffer.from(text) });
      const mouse = (/** @type {string} */ type, /** @type {object} */ at, more = {}) =>
        page('Input.dispatchMouseEvent', { type, ...at, ...more });
      await work({
        ...on,
        home,
        id,
        say,
        typed,
        outside,
        away,
        words: WORDS[language],
        /** Shows a page of NERV, signed in; what it opens in a new tab is noted, not opened. */
        show: async (/** @type {string} */ path) => {
          await page('Page.navigate', { url: 'about:blank' });
          await page('Page.navigate', { url: `${origin}${path}#code=${await code()}` });
          await until(`document.readyState === 'complete'`);
          await evaluate(`(window.tabs = [], window.open = (...a) => (window.tabs.push(a), null), 0)`);
        },
        open: async () => {
          await until(`!!document.querySelector('[data-testid="tm-open"]')`, 30000);
          await evaluate(
            `(document.querySelector('[data-testid="tm-plus"] button')?.offsetParent && document.querySelector('[data-testid="tm-plus"] button').click(), document.querySelector('[data-testid="tm-open"] button').click())`,
          );
          await until(`document.querySelector('.xterm-rows')?.textContent.includes('ready>')`, 30000);
          await until(`!!document.activeElement?.closest('[data-testid="tm-screen"]')`, 10000);
        },
        /** Clears the screen and prints `text` on it. */
        prints: async (/** @type {string} */ text) => {
          await say(`\x1b[2J\x1b[H${text}`);
          const last = text
            .replace(/\x1b\][^\x07]*\x07|\x1b\[[0-9;?]*[a-zA-Z]/g, '')
            .trim()
            .split(/\r?\n/)
            .at(-1)
            ?.slice(-12);
          await until(`document.querySelector('.xterm-rows').textContent.includes(${JSON.stringify(last)})`, 10000);
        },
        /** A press with the key on the first `words` of the screen; of several, on the last that stands in one row. */
        press: async (/** @type {string | string[]} */ asked, modifiers = KEY) => {
          const words = await evaluate(
            `${JSON.stringify([asked].flat())}.findLast((w) => [...document.querySelectorAll('.xterm-rows > div')].some((r) => r.textContent.includes(w)))`,
          );
          const at = await evaluate(`(() => {
            const rows = [...document.querySelectorAll('.xterm-rows > div')];
            const row = rows.find((r) => r.textContent.includes(${JSON.stringify(words)}));
            const range = document.createRange();
            const walk = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
            let left = row.textContent.indexOf(${JSON.stringify(words)}) + 1;
            for (let n; (n = walk.nextNode()); left -= n.length)
              if (left < n.length) { range.setStart(n, left); range.setEnd(n, left + 1); break; }
            const r = range.getBoundingClientRect();
            return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
          })()`);
          await mouse('mouseMoved', { x: at.x, y: at.y + 200 });
          await mouse('mouseMoved', at, { modifiers });
          await new Promise((done) => setTimeout(done, 50));
          await mouse('mousePressed', at, { modifiers, button: 'left', buttons: 1, clickCount: 1 });
          await mouse('mouseReleased', at, { modifiers, button: 'left', clickCount: 1 });
        },
        picture: async (/** @type {string} */ name) => {
          if (!PICTURES) return;
          const { data } = await page('Page.captureScreenshot', { format: 'png' });
          writeFileSync(join(PICTURES, `links-${name}-${language}.png`), Buffer.from(data, 'base64'));
        },
        key: async (/** @type {string} */ name, /** @type {number} */ number, more = {}) => {
          for (const type of ['keyDown', 'keyUp'])
            await page('Input.dispatchKeyEvent', {
              type,
              key: name,
              code: name,
              windowsVirtualKeyCode: number,
              ...more,
            });
        },
      });
      assert.deepEqual(on.errors, []);
    });
  } finally {
    udp.close();
    await terminals.stop();
    for (const s of [server, other])
      await new Promise((done) => {
        s.close(() => done(undefined));
        s.closeAllConnections();
      });
    store.close();
    rmSync(root, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  }
}

const of = (/** @type {string} */ id) => `document.querySelector('[data-testid="${id}"]')`;
const text = (/** @type {string} */ id) => `(${of(id)}?.textContent.trim() ?? '')`;
const heading = `document.querySelector('[data-testid="fp-page"] h1')?.textContent`;

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`B-647: a path or an address in a terminal opens with a press (${language})`, { timeout: 240000 }, async () => {
    await withPage(language, async (on) => {
      const { evaluate, until, show, open, prints, press, words, home, typed, picture } = on;
      await show('/coding');
      await open();
      const plan = `${home}/code/relay/docs/plan.md`;
      const isPlan = `${text('fv-path')} === 'docs/plan.md' && ${heading} === 'The plan'`;
      const close = async () => {
        await evaluate(
          `${of('fv-path')}.closest('.bx-wl-window').querySelector('[data-testid="tm-close"] button').click()`,
        );
        await until(`!${of('fv-path')}`);
      };

      // As an agent writes it: in a sentence, with what stands around it.
      for (const [said, on] of [
        [`The plan is in ${plan}.`, 'plan.md'],
        [`Read ${plan}, then go on`, 'plan.md'],
        [`The plan (${plan}) is new`, 'plan.md'],
        ['The plan: ~/code/relay/docs/plan.md!', '~/code'],
        [`file://${home}/code/relay/docs/plan.md`, 'file:'],
      ]) {
        await prints(said);
        await press(on);
        await until(isPlan, 15000);
        await close();
      }
      // A press without the key is the terminal's.
      await prints(`Again ${plan} once`);
      await press('Again', 0);
      await press('code/relay', 0);
      await new Promise((done) => setTimeout(done, 300));
      assert.equal(await evaluate(`!!${of('fv-path')}`), false);

      // A line that was named shows in the text, at that line.
      await prints(`See ${plan}:5.`);
      await press('plan.md');
      await until(`${text('fv-code')}.includes('Notes')`, 20000);
      assert.equal(
        await evaluate(`document.querySelector('[data-testid="fv-how"] [aria-selected="true"]').textContent.trim()`),
        words.text,
      );
      await close();

      // What is closed stays closed, and it is said why nothing opens.
      for (const [target, why] of [
        ['~/.ssh/config', words.closed('~/.ssh/config')],
        ['/etc/hosts', words.closed('/etc/hosts')],
        ['~/code/relay/none.md', words.gone('~/code/relay/none.md')],
      ]) {
        await prints(`in ${target} now`);
        await press(target.slice(0, 6));
        await until(`${text('tm-link')} === ${JSON.stringify(why)}`, 10000);
      }
      assert.equal(await evaluate(`!!${of('fv-path')}`), false);
      await picture('refused');
      await prints('a \x1b]8;;javascript:alert(1)\x07named link\x1b]8;;\x07 of a program');
      await press('named');
      await until(`${text('tm-link')} === ${JSON.stringify(words.kind)}`, 10000);

      // A web address opens in a new tab, also under other words.
      await prints('PR https://example.org/relay/pull/3, the \x1b]8;;https://example.org/notes\x07notes\x1b]8;;\x07.');
      await press('https');
      await press('notes');
      const tabs = ['https://example.org/relay/pull/3', 'https://example.org/notes'];
      assert.deepEqual(
        await evaluate('window.tabs'),
        tabs.map((url) => [url, '_blank', 'noopener,noreferrer']),
      );

      // A folder opens in a Files window.
      await prints('in ~/code/relay/docs/ now');
      await press('~/code');
      await until(`!!document.querySelector('[data-testid="fw-tree"] [data-path$="docs/shot.png"]')`, 15000);
      assert.deepEqual(
        typed.filter((/** @type {string} */ x) => !x.startsWith('\x1b')),
        [],
      );
    });
  });
}

test(
  'B-647: a path over several rows opens, wrapped by the terminal or broken by a program that has the mouse',
  { timeout: 240000 },
  async () => {
    await withPage('en', async (on) => {
      const { page, evaluate, until, show, open, prints, press, say, home, typed, words, key, picture } = on;
      await page('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
      await show('/coding');
      await open();
      const target = `${home}/code/previews/rules-map/index.html`;
      const shown = `${text('fv-path')} === 'code/previews/rules-map/index.html' && !!document.querySelector('[data-testid="fp-page"] iframe')`;
      const back = async () => {
        await evaluate(`${of('fv-path')} && [...document.querySelectorAll('#tm-windows [role=tab]')][0].click()`);
        await until(`!!document.querySelector('.xterm-screen')?.offsetParent`);
      };
      await until(`!!document.querySelector('.xterm-screen')?.offsetParent`);
      const cols = await evaluate(`(() => {
      const c = document.createElement('canvas').getContext('2d');
      const row = document.querySelector('.xterm-rows');
      c.font = getComputedStyle(row).font;
      return Math.floor(document.querySelector('.xterm-screen').getBoundingClientRect().width / c.measureText('W').width + 0.01);
    })()`);
      assert.ok(cols > 20 && cols < target.length, `the path takes several rows of ${cols}`);

      await prints(`It is ready: ${target}, open it`);
      await press(['/code/', 'previews', 'rules-map', '.html']);
      await until(shown, 15000);
      await back();

      // A whole screen of its own, the mouse taken, and its own line breaks behind two blanks, as Claude Code draws it.
      const room = cols - 2;
      const said = `It is ready: ${target}, open it`;
      const rows = [];
      for (let i = 0; i < said.length; i += room) rows.push((i ? '  ' : '⏺ ') + said.slice(i, i + room));
      await say('\x1b[?1049h\x1b[?1000h\x1b[?1002h\x1b[?1003h\x1b[?1006h');
      typed.length = 0;
      await prints(rows.join('\r\n'));
      await press(['/code/', 'previews', 'rules-map', '.html']);
      await until(shown, 15000);
      const presses = typed.join('').match(/\x1b\[<\d+;\d+;\d+[Mm]/g) ?? [];
      assert.deepEqual(
        presses.filter((/** @type {string} */ x) => Number(/<(\d+)/.exec(x)?.[1]) < 32),
        [],
        'the program hears no press',
      );
      await back();

      // A long address cannot hide where it leads in the list, and one with a name before its host does not open.
      const long = `https://${'relay-pull-requests-'.repeat(3)}x.example.org/voidbrain/relay/pull/3117/files-changed-in-it`;
      await say('\x1b[?1049l\x1b[?1000l');
      await prints(
        `\x1b]8;;${long}\x07PR one\x1b]8;;\x07 \x1b]8;;https://github.com:relay@evil.example/a\x07PR two\x1b]8;;\x07 end`,
      );
      await evaluate(`${of('tm-links')}.querySelector('button').click()`);
      const named = `[...document.querySelectorAll('[role=menu] [role=menuitem]')]`;
      await until(`${named}.length === 2`);
      const labels = await evaluate(`${named}.map((x) => x.textContent.trim())`);
      assert.ok(labels[0].startsWith(new URL(long).origin + '/'), labels[0]);
      assert.ok(labels[1].startsWith('https://evil.example/'), labels[1]);
      await evaluate(`${named}[1].click()`);
      await until(`${text('tm-link')}.includes('evil.example')`);
      assert.deepEqual(await evaluate('window.tabs'), []);
      await say('\x1b[?1049h\x1b[?1000h\x1b[?1002h\x1b[?1003h\x1b[?1006h');

      // Without a key or a mouse: the list of what is on the screen, by touch and by keyboard.
      await prints(rows.join('\r\n'));
      assert.equal(await evaluate(text('tm-links')), words.links);
      await evaluate(`${of('tm-links')}.querySelector('button').click()`);
      const items = `[...document.querySelectorAll('[role=menu] [role=menuitem]')]`;
      await until(`${items}.length === 1 && document.activeElement === ${items}[0]`);
      await picture('phone');
      await evaluate(AXE_SOURCE);
      assert.deepEqual(
        await evaluate(axeRun('.asked', { '.asked': 'as in test/terminal-scroll.browser.mjs' })),
        { violations: [], undecided: [] },
        'axe',
      );
      await key('Enter', 13, { text: '\r' });
      await until(shown, 15000);
      await back();
      await prints('nothing here');
      await evaluate(`${of('tm-links')}.querySelector('button').click()`);
      await until(`${text('tm-link')} === ${JSON.stringify(words.none)}`);
    });
  },
);

test(
  'B-647: Markdown and a picture show as a page, and a link in it opens in the same window',
  { timeout: 240000 },
  async () => {
    await withPage('en', async (on) => {
      const { evaluate, until, show, open, prints, press, words, picture } = on;
      await show('/coding');
      await open();
      await prints('in ~/code/relay/docs/plan.md now');
      await press('~/code');
      await until(`${heading} === 'The plan'`, 15000);
      const inPage = (/** @type {string} */ part) => `document.querySelector('[data-testid="fp-page"] ${part}')`;
      assert.deepEqual(
        await evaluate(
          `[${inPage('li strong')}.textContent, ${inPage('td')}.textContent, !!${inPage('img')}, !!${inPage('script')}, window.broken ?? 0]`,
        ),
        ['Due', 'Mon', false, false, 0],
      );
      await picture('markdown');
      await evaluate(AXE_SOURCE);
      const measured = { 'nerv-file-window': 'under the frame of its window; measured with textContrast below' };
      assert.deepEqual(await evaluate(axeRun('nerv-file-window', measured)), { violations: [], undecided: [] }, 'axe');
      assert.deepEqual(await evaluate(textContrast('nerv-file-window')), []);
      const link = (/** @type {string} */ name) =>
        evaluate(
          `[...document.querySelectorAll('[data-testid="fp-page"] a')].find((a) => a.textContent === '${name}').click()`,
        );
      await link('second');
      await until(`${of('fp-page')}.querySelector('[role=document]').scrollTop > 100`);
      await link('site');
      assert.deepEqual(await evaluate('window.tabs'), [['https://example.org/site', '_blank', 'noopener,noreferrer']]);
      await link('closed');
      await until(`${text('fv-note')} === ${JSON.stringify(words.closed('../../../.ssh/config'))}`);
      // To its text and back.
      const way = (/** @type {string} */ name) =>
        evaluate(
          `[...document.querySelectorAll('[data-testid="fv-how"] [role=tab]')].find((x) => x.textContent.trim() === '${name}').click()`,
        );
      await way(words.text);
      await until(`${text('fv-code')}.includes('# The plan')`, 20000);
      await way(words.page);
      await until(`${heading} === 'The plan'`);
      // The line that the link names.
      await link('Notes');
      await until(`${text('fv-path')} === 'notes/due day.md' && ${text('fv-code')}.includes('three')`, 20000);
      assert.equal(await evaluate(`document.querySelectorAll('nerv-file-window').length`), 1);

      await prints('see ~/code/relay/docs/shot.png now');
      await press('~/code');
      await until(`document.querySelector('[data-testid="fp-page"] img')?.naturalWidth === 1`, 15000);
    });
  },
);

test('B-647: an HTML file shows as a page that reaches neither NERV nor the network', { timeout: 240000 }, async () => {
  await withPage('en', async (on) => {
    const { evaluate, until, show, open, prints, press, words, outside, picture, id, call } = on;
    await show('/coding');
    await open();
    await evaluate(`addEventListener('message', (e) => e.data?.ran && (window.ran = e.origin)), 0`);
    await prints('drawn in ~/code/previews/rules-map/index.html now');
    await press('~/code');
    await until(`!!document.querySelector('[data-testid="fp-page"] iframe')`, 20000);
    assert.equal(await evaluate(text('fp-apart')), words.apart);
    // It is drawn: its own words, read from inside the frame.
    const drawn = async () => {
      const { targetInfos } = await call('Target.getTargets');
      const frame = targetInfos.find(
        (/** @type {any} */ t) => t.type === 'iframe' && t.url.includes('/api/files/page'),
      );
      if (!frame) return '';
      const { sessionId } = await call('Target.attachToTarget', { targetId: frame.targetId, flatten: true });
      return JSON.stringify(await call('DOM.getDocument', { depth: -1 }, sessionId));
    };
    for (let k = 0; k < 40 && !(await drawn()).includes('Rules map'); k++)
      await new Promise((done) => setTimeout(done, 100));
    assert.match(await drawn(), /Rules map/);
    await picture('html');
    // Its script, its refresh and what it loads: nothing comes of them.
    await new Promise((done) => setTimeout(done, 2500));
    assert.equal(await evaluate('window.ran ?? null'), null, 'no script ran');
    assert.deepEqual(outside, [], 'nothing left this page');
    assert.match(await evaluate('location.pathname'), /^\/coding/);

    // In a browser window of its own the terminal shows the file over itself.
    await show(`/coding?window=${await id()}`);
    await until(`document.querySelector('.xterm-rows')?.textContent.includes('rules-map')`, 30000);
    await prints('in ~/code/relay/docs/plan.md now');
    await press('~/code');
    await until(`!!document.querySelector('[data-testid="lf-panel"]') && ${heading} === 'The plan'`, 15000);
    await picture('own-window');
    await evaluate(`${of('lf-close')}.querySelector('button').click()`);
    await until(`!document.querySelector('[data-testid="lf-panel"]')`);
  });
});
