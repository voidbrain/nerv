// @ts-check
// B-405-T01 (owner 2026-12-14: "must have exact old eva style; new simple style is good"; 2026-12-23: "must be same as
// old"): under EVA · orange, dark and light, the same kinds of part on the old dashboard (/dashboard/) and the new one
// (/full) have the same corners, type, spacing and colours; a card's edge and badge have its pattern's colour; the CRT
// dips darken the page as the old ones do; on a phone fields keep 16 px. Simple keeps its own look. In Chrome (run
// `npm run build` first). Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { AXE_SOURCE, axeRun, textContrast } from './fixtures/axe.mjs';
import { browser } from './fixtures/browser.mjs';

const TEXT = ['font-size', 'font-family', 'letter-spacing', 'color'];
const BOX = ['border-radius', 'padding', 'border', 'background-color'];
const PART = [...TEXT, ...BOX];

/** [part, old selector, new selector, properties]: the first visible match on each page. */
const PAIRS = /** @type {[string, string, string, string[]][]} */ ([
  ['page', 'body', 'nerv-dashboard', [...TEXT, 'line-height', 'padding', 'background-color']],
  ['panels', '.wrap', 'nerv-dashboard > main', ['row-gap']],
  [
    'panel',
    '#p-sorties',
    'nerv-sorties-panel .nerv-panel > .bx-card',
    ['border-radius', 'border', 'background-color', 'box-shadow'],
  ],
  [
    'panel title bar',
    '#p-sorties > .hdr',
    'nerv-sorties-panel .bx-card-head',
    ['padding', 'background-color', 'border-bottom'],
  ],
  ['panel title', '#p-sorties > .hdr > span', 'nerv-sorties-panel h2', [...TEXT, 'font-weight', 'text-transform']],
  ['panel count', '#p-sorties > .hdr .sub', 'nerv-sorties-panel .so-meta', PART],
  ['page header', 'header.top', '.dash-head', [...BOX, 'border-left', 'box-shadow']],
  ['name', '.brand-block', '.dash-brand', [...PART, 'font-weight']],
  ['live line', 'aside.banner', '.eva-live', [...BOX, 'font-size']],
  ['title', '.brand h1', '.dash-title b', [...TEXT, 'font-weight']],
  ['title in Japanese', '.brand h1 .k', '.dash-title [lang=ja]', [...TEXT, 'font-weight']],
  ['line under the title', '.brand .tag', '.dash-title small', TEXT],
  ['name in Japanese', '.brand-block .jp-only', '.dash-brand [lang=ja]', [...TEXT, 'font-weight']],
  ['name, second word', '.brand-block .ver', '.dash-brand > span:last-child', [...PART, 'font-weight']],
  ['clock', '#clock', '.clock b', TEXT],
  ['header label', 'header.top label', '.dash-head .theme label', ['font-size', 'font-family', 'color']],
  ['header field', '#theme', '.dash-head select', PART],
  ['header button', '#btn-crt', '[data-testid=dash-crt]', PART],
  ['MAGI frame', '#magi-big', 'nerv-sephirot-tree .system', ['border', 'background-color']],
  ['MAGI title', '#magi-big .mtitle b', 'nerv-sephirot-tree .title b', ['font-size', 'color']],
  ['portrait', '#magi-big .av', 'nerv-sephirot-tree .title nerv-pixel-mark', ['width', 'height', 'background-color']],
  ['tile', '#q-next', '.glance-tile[data-tile=next] bx-stat', BOX],
  ['tile label', '#q-next .qt', '.glance-tile[data-tile=next] .bx-stat-label', [...TEXT, 'text-transform']],
  ['tile value', '#q-next .qv', '.glance-tile[data-tile=next] .bx-stat-value', [...TEXT, 'font-weight']],
  ['tile detail', '#q-next .qd', '.glance-tile[data-tile=next] .bx-stat-detail', TEXT],
  ['small button', '.btn.sm[data-f]:not(.on)', '.so-btn[aria-pressed=false]', PART],
  ['small button, chosen', '.btn.sm[data-f].on', '.so-btn[aria-pressed=true]', PART],
  ['search field', '#sortie-q', '.so-search', PART],
  ['sortie', '#sortie-list .card', '.so-row', BOX],
  ['sortie title', '#sortie-list .row > .b', '.so-title', [...TEXT, 'font-weight']],
  ['sortie reason', '#sortie-list .whyline', '.so-why', [...TEXT, 'opacity']],
  ['sortie pattern', '#sortie-list .row.small .badge', '.so-pattern', PART],
  ['sortie badge', '#sortie-list .row > .badge', '.so-state', [...PART.filter((p) => p !== 'border'), 'font-weight']],
  [
    'approval card, blue',
    '.apcard.blue',
    '.nd-card[data-pattern=blue]',
    ['border-radius', 'padding', 'background-color', 'border-left'],
  ],
  ['approval card, green', '.apcard.green', '.nd-card[data-pattern=green]', ['border-left']],
  [
    'pattern badge, blue',
    '.apcard.blue .badge',
    '.nd-card[data-pattern=blue] .nd-badge',
    [...TEXT, 'padding', 'background-color', 'border-radius'],
  ],
  ['approval title', '.apcard .what', '.nd-what', [...TEXT, 'font-weight']],
  ['reason', '.apcard .why', '.nd-why', TEXT],
  ['arguments', '.apcard code', '.nd-args', [...PART, 'line-height']],
  ['vote', '.vchip.approve', '.nd-chip[data-vote=approve]', PART],
  ['approve', '.apcard .btn.primary', '.nd-card .nerv-act.primary button', PART],
  ['edit', '.apcard .btn[data-d=edit]', '.nd-acts .nerv-act:not(.primary, .danger) button', PART],
  ['reject', '.apcard .btn.danger', '.nd-card .nerv-act.danger button', PART],
  ['log', '#log', 'nerv-comms-panel bx-message-log', ['padding', 'height', 'background-color', 'line-height']],
  [
    'trace line',
    '#log .msg',
    'nerv-comms-panel bx-message',
    [...TEXT, 'line-height', 'padding', 'column-gap', 'border'],
  ],
  ['trace time', '#log .ts', 'nerv-comms-panel bx-message time', [...TEXT, 'margin-right', 'display']],
  [
    'trace speaker',
    '#log .who',
    'nerv-comms-panel .bx-message-who',
    [...TEXT, 'font-weight', 'margin-right', 'display'],
  ],
  [
    'trace portrait',
    '#log .av',
    'nerv-comms-panel bx-message nerv-pixel-mark',
    ['width', 'height', 'background-color', 'border-width'],
  ],
  ['trace filter', '#p-comms [data-lf=chat]', '#comms .bx-card-head [data-filter=chat]', PART],
  ['trace filter, chosen', '#p-comms [data-lf=all]', '#comms .bx-card-head [data-filter=all]', PART],
  ['field portrait', '.chat .av', 'nerv-comms-panel bx-composer nerv-pixel-mark', ['width', 'height']],
  ['chat field', '.chat input', 'nerv-comms-panel bx-composer input', PART],
  ['send', '.chat button[type=submit]', 'nerv-comms-panel bx-composer bx-button button', PART],
  ['mark as read', '#btn-seen', 'nerv-away-panel bx-button button', ['font-size', 'padding']],
  ['new conversation', '#chat-new', 'nerv-comms-panel .fresh', PART],
  ['debrief text', '#away > .small', 'nerv-away-panel .aw-summary', TEXT],
  ['health row', '#health .health-row', 'nerv-health-panel .row dt', [...TEXT, 'line-height']],
  ['title bar button', '#btn-doctor', '[data-testid=hl-run-doctor] button', PART],
  ['settings label', '#settings .field-grid > span', 'nerv-settings-panel .grid > span', TEXT],
  [
    'settings field',
    '#p-settings input[type=number]',
    'nerv-settings-panel input[type=number]',
    ['font-size', 'font-family', 'border-radius', 'background-color'],
  ],
]);

/** Every colour as rgba numbers, so a mix and the same colour written plainly compare equal. */
const STYLES = `(sel, props) => {
  const el = [...document.querySelectorAll(sel)].find((e) => e.getClientRects().length);
  if (!el) return null;
  const canvas = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true });
  const plain = (c) => { canvas.clearRect(0, 0, 1, 1); canvas.fillStyle = c; canvas.fillRect(0, 0, 1, 1); return 'rgba(' + [...canvas.getImageData(0, 0, 1, 1).data] + ')'; };
  const cs = getComputedStyle(el);
  return Object.fromEntries(props.map((p) => [p, cs.getPropertyValue(p).replace(/(?:rgba?|color)\\([^()]*\\)/g, plain)]));
}`;

/** Every Japanese and Hebrew text that shows, and how high and what the header is. */
const SCRIPTS = `(() => {
  const found = [], bare = [];
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    const words = n.data.match(/[\\u0590-\\u05ff]+|[\\u3040-\\u30ff\\u3400-\\u9fff]+/g);
    if (!words || !n.parentElement.checkVisibility()) continue;
    found.push(...words);
    const lang = /[\\u0590-\\u05ff]/.test(words[0]) ? 'he' : 'ja';
    if (n.parentElement.closest('[lang]')?.lang !== lang || !n.parentElement.closest('[aria-hidden=true]')) bare.push(...words);
  }
  return { found: found.sort(), bare };
})()`;
/** @param {string} header @param {string} name @param {string} title */
const HEADER = (header, name, title) => `(() => {
  const text = (s) => document.querySelector(s)?.textContent.replace(/\\s+/g, ' ').trim();
  return { height: Math.round(document.querySelector('${header}').getBoundingClientRect().height), name: text('${name}')?.replace(/ /g, ''), title: text('${title}')?.replace(/ /g, '') };
})()`;

/** B-405-T03: the LIVE line and Comms' title as they read, the time left out. @param {string} live @param {string} title */
const COMMS = (live, title) => `[...document.querySelectorAll('${live}, ${title}')]
  .map((e) => e.innerText.replace(/\\s+/g, ' ').trim().toLowerCase().replace(/\\d\\d:\\d\\d:\\d\\d/, 'TIME'))`;
/** Each line of the trace: its portrait, and whether time, speaker and words start on one row, a long line under them. */
const ROWS = `[...document.querySelectorAll('nerv-comms-panel bx-message')].map((m) => {
  const top = (e) => { const r = document.createRange(); r.selectNodeContents(e); return [...r.getClientRects()].filter((b) => b.width > 1); };
  const words = top(m.querySelector('.bx-message-body')), main = m.querySelector('.bx-message-main').getBoundingClientRect();
  const firsts = [top(m.querySelector('time'))[0], top(m.querySelector('.bx-message-who'))[0], words[0]].map((b) => b.top);
  return !!m.querySelector('nerv-pixel-mark') && Math.max(...firsts) - Math.min(...firsts) < 3 && words.slice(1).every((b) => Math.abs(b.left - main.left) < 2 || b.top - words[0].top < 3);
})`;

/** What the panels say, as the old page says it. */
const WORDS = `(async () => {
  const all = (sel) => [...document.querySelectorAll(sel)].map((e) => e.textContent.replace(/\\s+/g, ' ').trim());
  if (!document.querySelector('.so-row[aria-pressed=true]')) document.querySelector('.so-row').click();
  for (let i = 0; i < 100 && !document.querySelector('.sd-votes li'); i++) await new Promise((r) => setTimeout(r, 50));
  return {
    seats: all('.nd-card:first-of-type .nd-chip').map((t) => t.split(' ')[0]).slice(0, 2),
    toolFirst: all('.nd-args').map((t) => /^[a-z]+\\.[a-z_]+ \\{/.test(t)),
    undo: all('.nd-undo').sort(),
    asked: all('.nd-asked').map((t) => /^asked \\d+ s ago$/.test(t)),
    keys: all('.nd-keys kbd').filter((k, i) => getComputedStyle(document.querySelectorAll('.nd-keys kbd')[i]).borderStyle === 'solid'),
    quietRow: document.querySelector('[data-field=quietFrom]').closest('.hour').contains(document.querySelector('[data-field=quietUntil]')) ? document.querySelector('[data-field=quietFrom]').closest('.hour').previousElementSibling.textContent.trim() : 'two rows',
    row: [...document.querySelectorAll('.so-row')].map((e) => e.innerText.replace(/\\s+/g, ' ').trim().replace(/\\d\\d:\\d\\d/, 'TIME').replace(/S-[0-9A-F]{4}/, 'S-ID')),
    find: document.querySelector('.so-search').placeholder.endsWith(' ( / )'),
    updates: [...document.querySelectorAll('nerv-settings-panel form :is(h3, .grid > span)')].filter((e) => e.textContent.trim() === 'Updates' && getComputedStyle(e).display !== 'none').length,
    plan: all('.sd-votes li').map((t) => t.split(':')[0]).slice(0, 2),
  };
})()`;

/** F-130-T38: the fields of Settings that leave their column, any value that is cut (the brief's beside its Italian label too), rows that these move, and (F-130-T48) pairs on two rows. */
const SETTINGS_FIT = `(() => {
  const form = document.querySelector('nerv-settings-panel [data-testid=st-form]');
  const field = (name) => form.querySelector('[data-field=' + name + ']');
  const places = () => ['checkHour', 'quietFrom', 'quietUntil', 'briefAt'].map((n) => field(n).getBoundingClientRect()).map((r) => [r.left, r.top, r.width].map(Math.round).join()).join(' ');
  const edge = form.getBoundingClientRect().right + 0.5;
  const fresh = field('channelFreshSeconds'), was = fresh.value;
  fresh.value = '3600';
  const out = [...form.querySelectorAll('input, select')]
    .filter((e) => e.getBoundingClientRect().right > edge || (e.type === 'number' && e.scrollWidth > e.clientWidth) || (e.dataset.field === 'timeZone' && e.scrollWidth > e.clientWidth))
    .map((e) => e.dataset.field);
  const brief = field('briefAt').parentElement.previousElementSibling, said = brief.textContent;
  brief.textContent = 'Riepilogo quotidiano';
  const time = field('briefAt'), alone = time.cloneNode();
  alone.value = time.value;
  alone.style.cssText = 'position:absolute;flex:none;width:max-content;max-width:none';
  time.after(alone);
  if (time.getBoundingClientRect().width < alone.getBoundingClientRect().width - 0.5) out.push('briefAt cut');
  alone.remove();
  out.push(...[...form.querySelectorAll('input, select')].filter((e) => e.getBoundingClientRect().right > edge).map((e) => e.dataset.field + ' out beside the Italian label'));
  brief.textContent = said;
  fresh.value = was;
  const own = [field('timeZone'), fresh.parentElement].flatMap((e) => [e.previousElementSibling, e]);
  const before = places();
  own.forEach((e) => (e.style.display = 'none'));
  if (places() !== before) out.push('the rows above moved');
  own.forEach((e) => (e.style.display = ''));
  const mid = (name) => { const r = field(name).getBoundingClientRect(); return (r.top + r.bottom) / 2; };
  for (const [a, b] of [['quietFrom', 'quietUntil'], ['briefEnabled', 'briefAt']]) if (Math.abs(mid(a) - mid(b)) > 1.5) out.push(a + ' above ' + b);
  return out;
})()`;

test(
  'B-405: under EVA · orange the new dashboard looks as the old one, dark and light',
  { timeout: 300000 },
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-eva-look-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-eva-look-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const store = new Store(':memory:', undefined, { home });
    Object.assign(store, {
      modelUsage: async (/** @type {number} */ before, /** @type {number} */ limit) => store.usage.page(before, limit),
      lilith: { list: async () => store.memory.list(), episodes: async () => store.memory.episodes() },
    });
    const facts = store.ledger.openSortie('owner', 'Neutral facts', 'trusted');
    store.runAction(facts, { tool: 'memory.remember', args: { text: 'Ada likes tea' }, stage: 'prototype' });
    const errand = store.ledger.openSortie('owner', 'Neutral errand', 'trusted');
    store.runAction(errand, {
      tool: 'reminders.add',
      args: { title: 'Neutral reminder', due: '2099-01-01T08:00:00Z' },
      stage: 'prototype',
    });
    const token = 'e'.repeat(32);
    // Read, and none: while the bases are not read, /full does not say that there is no other one, as the old page does.
    Object.assign(store, { bases: async () => [] });
    const server = makeServer(store, token, { webRoot: root, language: 'en', timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const code = async () =>
          (
            await (
              await fetch(origin + '/api/session/codes', {
                method: 'POST',
                headers: { authorization: 'Bearer ' + token },
              })
            ).json()
          ).code;
        /** @param {number} width @param {number} height */
        const size = (width, height) =>
          page('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
        /** @param {string} sel @param {string[]} props @returns {Promise<Record<string, string> | null>} */
        const styles = (sel, props) => evaluate(`(${STYLES})(${JSON.stringify(sel)}, ${JSON.stringify(props)})`);
        /** @param {object} look */
        const open = async (look) => {
          const text = JSON.stringify(look);
          await evaluate(
            `localStorage.setItem('nerv.dashboard.prefs', ${JSON.stringify(text)}); localStorage.setItem('nerv.workspace.theme', ${JSON.stringify(text)})`,
          );
          await page('Page.navigate', { url: 'about:blank' });
          await page('Page.navigate', { url: origin + '/full#code=' + (await code()) });
          await until(
            `!!document.querySelector('.so-row') && document.querySelectorAll('.nd-card').length === 2 && !!document.querySelector('nerv-comms-panel bx-composer input') && !!document.querySelector('nerv-settings-panel input[type=number]') && !!document.querySelector('nerv-health-panel [data-row=update]')`,
            30000,
          );
        };
        await size(1440, 1000);
        /** @type {string[]} */
        const found = [];
        for (const mode of ['dark', 'light']) {
          const look = { theme: 'eva', mode, accent: 'orange' };
          await page('Page.navigate', { url: 'about:blank' });
          await page('Page.navigate', { url: origin + '/dashboard/#code=' + (await code()) });
          await until(`!!document.getElementById('clock-date')?.textContent`, 30000);
          await evaluate(`localStorage.setItem('nerv.dashboard.prefs', ${JSON.stringify(JSON.stringify(look))})`);
          await page('Page.navigate', { url: origin + '/dashboard/' });
          await until(
            `document.body.classList.contains('mode-${mode}') && document.querySelectorAll('.apcard').length === 2 && !!document.querySelector('#sortie-list .card')`,
            30000,
          );
          const old = [];
          for (const [, sel, , props] of PAIRS) old.push(await styles(sel, props));
          await until(`document.querySelectorAll('#log .msg').length > 1`, 10000);
          const oldComms = await evaluate(
            COMMS('aside.banner > div:first-of-type', '#p-comms > .hdr > span:first-child'),
          );
          const oldHead = await evaluate(HEADER('header.top', '.brand-block', '.brand > div:last-child'));
          const tiles = await evaluate(
            `[...document.querySelectorAll('.questions .qt')].map((e) => e.textContent.trim())`,
          );
          const oldScripts = [(await evaluate(SCRIPTS)).found];
          await evaluate(`document.querySelector('#sortie-list .card').click()`);
          await until(`document.querySelector('.mseat[data-v=approve]') !== null`, 10000);
          oldScripts.push((await evaluate(SCRIPTS)).found);
          await open(look);
          await until(`document.querySelectorAll('nerv-comms-panel bx-message').length > 1`, 10000);
          assert.deepEqual(
            await evaluate(COMMS('.eva-live .live', '#dash-comms')),
            oldComms,
            `${mode}: LIVE and Comms`,
          );
          const rows = await evaluate(ROWS);
          assert.ok(rows.length > 1 && rows.every(Boolean), `${mode}: each trace line on one row: ${rows}`);
          const newHead = await evaluate(HEADER('.dash-head', '.dash-brand', '.dash-title'));
          assert.deepEqual([newHead.name, newHead.title], [oldHead.name, oldHead.title], `${mode}: the header's words`);
          assert.deepEqual(
            await evaluate(
              `[...document.querySelectorAll('.glance-tile .bx-stat-label')].map((e) => e.textContent.trim())`,
            ),
            tiles,
            `${mode}: the tiles' names`,
          );
          assert.deepEqual(
            await evaluate(`(() => {
              const box = (s) => document.querySelector(s).getBoundingClientRect();
              const lines = (e) => { const r = document.createRange(); r.selectNodeContents(e); return new Set([...r.getClientRects()].map((b) => Math.round(b.top))).size; };
              return {
                kanji: [...document.querySelectorAll('nerv-dashboard [lang=ja]')].filter((e) => e.checkVisibility() && e.textContent.trim()).every((e) => lines(e) === 1),
                version: box('[data-testid=dash-build]').bottom <= box('.clock > span').top + 1,
              };
            })()`),
            { kanji: true, version: true },
            `${mode}: no Japanese word on two lines, the version clear of the date`,
          );
          if (Math.abs(newHead.height - oldHead.height) > 4)
            found.push(`${mode} · header height: old ${oldHead.height}, new ${newHead.height}`);
          const scripts = [await evaluate(SCRIPTS)];
          await evaluate(`document.querySelector('.so-row').click()`);
          await until(`!!document.querySelector('.sd-votes li') && document.body.textContent.includes('承認')`, 10000);
          scripts.push(await evaluate(SCRIPTS));
          await evaluate(`document.querySelector('.so-row').click()`);
          assert.deepEqual(
            scripts.map((s) => s.found),
            oldScripts,
            `${mode}: every Japanese and Hebrew text of the old page`,
          );
          assert.deepEqual(
            scripts.flatMap((s) => s.bare),
            [],
            'named as Japanese or Hebrew, and not read aloud',
          );
          for (const [i, [part, , sel, props]] of PAIRS.entries()) {
            const was = old[i],
              now = await styles(sel, props);
            if (!was || !now) found.push(`${mode} · ${part}: ${was ? 'no new part' : 'no old part'}`);
            else
              for (const p of props)
                // The old light badge's contrast is 3.8: the new one is darker on purpose, and axe checks it below.
                if (
                  was[p] !== now[p] &&
                  !(mode === 'light' && part === 'sortie badge' && p === 'color') &&
                  // So is the violet of the MAGI's small title: lighter in dark mode, for its contrast (F-130-T07).
                  !(mode === 'dark' && part === 'MAGI title' && p === 'color')
                )
                  found.push(`${mode} · ${part} · ${p}: old ${was[p]}, new ${now[p]}`);
          }
          // The words and marks of the old card, Debrief and Settings (coordinator 2026-12-23).
          assert.deepEqual(
            await evaluate(WORDS),
            {
              seats: ['MELCHIOR', 'BALTHASAR'],
              toolFirst: [true, true],
              undo: ['undo: memory.forget', 'undo: reminders.cancel'],
              asked: [true, true],
              keys: ['a', 'r', '/'],
              quietRow: 'Quiet hours',
              row: [
                'S-ID · Neutral errand NEEDS YOU TIME · 1 action G Waits for you to approve reminders.add: Sync Ratio 60% below 80%.',
                'S-ID · Neutral facts NEEDS YOU TIME · 1 action B Waits for you to approve memory.remember: Casper (intent) verdict unavailable; the owner decides.',
              ],
              find: true,
              updates: 1,
              plan: ['MELCHIOR', 'BALTHASAR'],
            },
            `${mode}: the old page's words`,
          );
          // Side by side as on the old page, and nothing cut off that the old page shows whole.
          assert.deepEqual(
            await evaluate(`(() => {
              const top = (e) => Math.round(e.getBoundingClientRect().top);
              const mode = document.querySelector('nerv-settings-panel [data-field=mode]');
              const usage = document.querySelector('.glance-tile[data-tile=budget] .bx-stat-detail');
              const update = document.querySelector('nerv-health-panel [data-row=update] dd');
              const wide = Object.assign(document.createElement('select'), { innerHTML: '<option>Apply after notice</option>' });
              mode.after(wide);
              wide.style.cssText = 'position:absolute;width:auto';
              const need = wide.getBoundingClientRect().width;
              wide.remove();
              return {
                asked: [...document.querySelectorAll('.nd-asked')].map((e) => top(e) === top(e.nextElementSibling)),
                mode: mode.getBoundingClientRect().width >= need,
                usage: usage.getBoundingClientRect().height < 20,
                update: !update.querySelector('button') || update.querySelector('button').getBoundingClientRect().left > update.querySelector('span').getBoundingClientRect().right,
              };
            })()`),
            { asked: [true, true], mode: true, usage: true, update: true },
            `${mode}: the old page's lines`,
          );
          assert.deepEqual(await evaluate(SETTINGS_FIT), [], `${mode}: Settings' fields in their column`);
          const tones = ['--ok', '--danger', '--warn'];
          assert.deepEqual(
            await evaluate(
              `[...document.querySelectorAll('.aw-summary [data-tone]')].slice(0, 3).map((e) => getComputedStyle(e).color + ' ' + getComputedStyle(e).fontWeight)`,
            ),
            await evaluate(
              `${JSON.stringify(tones)}.map((v) => { const e = document.querySelector('nerv-dashboard').appendChild(document.createElement('i')); e.style.color = 'var(' + v + ')'; const c = getComputedStyle(e).color; e.remove(); return c + ' 700'; })`,
            ),
            `${mode}: the Debrief's numbers in their colours`,
          );
          await page('Input.dispatchKeyEvent', { type: 'keyDown', key: '/', text: '/' });
          await page('Input.dispatchKeyEvent', { type: 'keyUp', key: '/' });
          assert.deepEqual(
            await evaluate(`[document.activeElement.id, document.activeElement.value]`),
            ['so-q', ''],
            'the / key goes to the search',
          );
          await evaluate(`document.activeElement.blur()`);
          await evaluate(AXE_SOURCE);
          const axe = await evaluate(axeRun('nerv-dashboard'));
          if (axe.violations.length) found.push(`${mode} · axe: ${JSON.stringify(axe.violations)}`);
        }
        assert.deepEqual(found, [], found.join('\n'));

        // The CRT: off until chosen; then the old page's dips, on the page itself and not on the scanlines over it.
        const flicker = (/** @type {string} */ sel) =>
          `[...document.querySelectorAll('${sel}')].map((e) => { const a = e.getAnimations().find((x) => /flicker/.test(x.animationName ?? '')); return a ? a.effect.getTiming().duration + ' ' + a.effect.getKeyframes().map((k) => +(k.offset * 100).toFixed(2) + ' ' + Number(k.opacity)).join() : 'none'; })`;
        // What the old page's own animation does, read from the browser and not from its text.
        const dark = JSON.stringify({ theme: 'eva', mode: 'dark', accent: 'orange' });
        await evaluate(`localStorage.setItem('nerv.dashboard.prefs', ${JSON.stringify(dark)})`);
        await page('Page.navigate', { url: 'about:blank' });
        await page('Page.navigate', { url: origin + '/dashboard/#code=' + (await code()) });
        // The page's text has the class and the button before its script answers a click: the script has run once it is loaded.
        await until(
          `document.readyState === 'complete' && document.body.classList.contains('mode-dark') && !!document.getElementById('btn-crt')`,
          30000,
        );
        await evaluate(`document.getElementById('btn-crt').click()`);
        await until(`document.body.classList.contains('crt-on')`, 5000);
        const [was] = await evaluate(flicker('.wrap'));
        assert.match(was, /^31000 0 1,9 0\.93,/);
        await evaluate(`document.getElementById('btn-crt').click()`);
        const parts = '.dash-head, nerv-crt-overlay, nerv-dashboard > main';
        await open({ theme: 'eva', mode: 'dark', accent: 'orange' });
        assert.deepEqual(await evaluate(flicker(parts)), ['none', 'none', 'none'], 'the CRT is off by default');
        await evaluate(`document.querySelector('[data-testid=dash-crt]').click()`);
        await until(`!!document.querySelector('nerv-crt-overlay.on')`, 5000);
        assert.deepEqual(await evaluate(flicker(parts)), [was, 'none', was], 'the page dips as the old one');
        await page('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
        assert.deepEqual(await evaluate(flicker(parts)), ['none', 'none', 'none'], 'reduced motion: no dips');
        await page('Emulation.setEmulatedMedia', { features: [] });
        await evaluate(`document.querySelector('[data-testid=dash-crt]').click()`);

        // A phone: fields keep 16 px, or iOS zooms in, and nothing is wider than the screen.
        await size(390, 844);
        for (const sel of [
          '.so-search',
          'nerv-comms-panel bx-composer input',
          'nerv-settings-panel input[type=number]',
          '.dash-head select',
        ])
          assert.equal((await styles(sel, ['font-size']))?.['font-size'], '16px', sel);
        assert.equal(
          await evaluate('document.documentElement.scrollWidth <= innerWidth'),
          true,
          'no wider than the phone',
        );
        assert.equal(
          await evaluate(
            `[...document.querySelectorAll('.dash-brand, .dash-title b')].every((e) => e.getBoundingClientRect().height < 45)`,
          ),
          true,
          'the name and the title keep one line each',
        );

        assert.equal(
          await evaluate(
            `Math.round(document.querySelector('.glance').getBoundingClientRect().top - document.querySelector('.dash-head').getBoundingClientRect().bottom)`,
          ),
          8,
          'the tiles stand 8 px under the header',
        );

        assert.equal(
          await evaluate(
            `(() => { const a = document.querySelector('nerv-settings-panel [data-field=mode]').getBoundingClientRect(), b = document.querySelector('[data-testid=st-pair]').getBoundingClientRect(); return a.right <= b.left || a.bottom <= b.top || b.bottom <= a.top; })()`,
          ),
          true,
          'no field over Pair a device',
        );
        assert.deepEqual(await evaluate(SETTINGS_FIT), [], "a phone: Settings' fields in their column");

        // Simple keeps its own look.
        await size(1440, 1000);
        await open({ theme: 'simple', mode: 'dark', accent: 'orange' });
        for (const [part, look] of Object.entries({
          '.nerv-panel > .bx-card': { 'border-radius': '8px' },
          '.bx-card-head': { padding: '16px 16px 0px', 'border-bottom-width': '0px' },
          '.bx-card-body': { padding: '0px 16px 16px', 'margin-top': '12px' },
        }))
          assert.deepEqual(await styles(`nerv-sorties-panel ${part}`, Object.keys(look)), look);
        assert.deepEqual(await styles('nerv-sorties-panel h2', ['font-size', 'font-family']), {
          'font-size': '13px',
          'font-family': 'system-ui, sans-serif',
        });
        assert.deepEqual((await evaluate(SCRIPTS)).found, [], 'Simple has no Japanese or Hebrew');
        const simple = await evaluate(WORDS);
        assert.deepEqual(
          [simple.seats, simple.toolFirst, simple.quietRow, simple.plan, simple.find, simple.updates],
          [['RULES', 'PROTECT'], [false, false], 'Quiet hours', ['RULES', 'PROTECT'], false, 1],
          'Simple keeps its words',
        );
        assert.deepEqual(
          simple.undo,
          ['undo: memory.forget', 'undo: reminders.cancel'],
          'what undoes it, in every look',
        );

        // F-178-T09: every panel's button keeps readable words with the pointer on it, in the four looks: the ground of
        // a panel's head is the accent in EVA, so a button's own hover colour must not win there.
        const unread = [];
        let pointed = 0;
        for (const theme of ['simple', 'eva'])
          for (const mode of ['dark', 'light']) {
            await open({ theme, mode, accent: 'orange' });
            const buttons = `[...document.querySelectorAll('.nerv-panel button')].filter((b) => !b.disabled && b.checkVisibility() && b.textContent.trim())`;
            const count = await evaluate(`${buttons}.length`);
            for (let i = 0; i < count; i++) {
              const at = await evaluate(`(() => {
                const b = ${buttons}[${i}];
                if (!b) return null;
                document.querySelector('[data-pointed]')?.removeAttribute('data-pointed');
                b.parentElement.setAttribute('data-pointed', '');
                b.scrollIntoView({ block: 'center', behavior: 'instant' });
                const r = b.getBoundingClientRect();
                return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
              })()`);
              if (!at) continue;
              await page('Input.dispatchMouseEvent', { type: 'mouseMoved', ...at });
              const seen = await evaluate(`(async () => {
                await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
                const box = document.querySelector('[data-pointed]');
                const b = box?.querySelector('button:hover');
                if (!b) return null;
                await Promise.all(b.getAnimations({ subtree: true }).filter((a) => a instanceof CSSTransition).map((a) => a.finished.catch(() => {})));
                return ${textContrast('[data-pointed]')};
              })()`);
              if (!seen) continue;
              pointed++;
              for (const f of seen) unread.push(`${theme} ${mode}: ${f.text} (${f.class}) ${f.ratio}`);
            }
          }
        assert.ok(pointed > 80, `the pointer was on ${pointed} buttons`);
        assert.deepEqual([...new Set(unread)], [], 'readable with the pointer on it');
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
