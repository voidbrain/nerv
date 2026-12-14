// @ts-check
// B-299-T01 (owner 2026-12-11, the river's Zoom drawn white in a dark theme: "this is not the first time. didn't we
// have a fail first test?"): the class guard. In every theme and accent in dark mode, every select, text field and
// button on each Workshop view (Graph, Tree, River with its group panel and plan column, Timeline, Summary, Your turn)
// and on the dashboard, native or Bricks, has a background no lighter than its panel unless it is one of the theme's
// own colours (an accent button), and a text colour from the theme or lighter than its panel: never the user agent's
// or Bricks' light base, which a component falls back to when its --bx-… token map misses a token. In Chrome (run
// `npm run build` first). Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { Store } from '../src/store.ts';
import { databasePath } from '../src/config.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { ACCENTS, tokenStyle } from '../src/dashboard-theme.ts';
import { browser } from './fixtures/browser.mjs';

/** @type {import('../src/dashboard-theme.ts').ThemeChoice[]} */
const LOOKS = /** @type {const} */ (['simple', 'eva']).flatMap((theme) =>
  /** @type {(keyof typeof ACCENTS)[]} */ (Object.keys(ACCENTS)).map((accent) => ({
    theme,
    mode: /** @type {const} */ ('dark'),
    accent,
  })),
);

/**
 * The controls in `scope` drawn lighter than their panel, or with a text colour that is neither the theme's nor
 * lighter than the panel. `tokens` are the theme's colours as the page writes them. A background with alpha is laid
 * over its panel first; 0.05 of relative luminance is the tolerance for a hover or selection tint.
 */
const offenders = (scope, tokens) => `(() => {
  const tokens = new Set(${JSON.stringify(tokens)});
  const rgba = (c) => { const m = c.match(/[\\d.]+/g) ?? ['0', '0', '0', '0']; return [+m[0], +m[1], +m[2], m[3] === undefined ? 1 : +m[3]]; };
  const lum = ([r, g, b]) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
  const panelOf = (el) => { for (let e = el; e; e = e.parentElement) { const c = rgba(getComputedStyle(e).backgroundColor); if (c[3] > 0.5) return c; } return rgba(getComputedStyle(document.body).backgroundColor); };
  const over = (top, under) => top.slice(0, 3).map((v, i) => v * top[3] + under[i] * (1 - top[3]));
  const name = (el) => (el.getAttribute('aria-label') || el.getAttribute('title') || el.textContent || el.placeholder || el.name || '').trim().slice(0, 40);
  const where = (el) => (el.closest('[data-testid]')?.getAttribute('data-testid') ?? '') + ' ' + el.tagName.toLowerCase() + '.' + [...el.classList].join('.');
  const out = [];
  for (const el of document.querySelectorAll(${JSON.stringify(scope)} + ' :is(select, textarea, button, input:not([type=checkbox], [type=radio], [type=range], [type=color], [type=hidden]))')) {
    const cs = getComputedStyle(el);
    if (!el.getClientRects().length || cs.visibility === 'hidden') continue;
    const panel = panelOf(el.parentElement), bg = rgba(cs.backgroundColor), fg = rgba(cs.color);
    const back = over(bg, panel);
    if (bg[3] > 0 && !tokens.has(cs.backgroundColor) && lum(back) > lum(panel) + 0.05)
      out.push(where(el) + ' "' + name(el) + '": background ' + cs.backgroundColor + ' on ' + 'rgb(' + panel.slice(0, 3).join(', ') + ')');
    if (!tokens.has(cs.color) && lum(over(fg, back)) <= lum(back))
      out.push(where(el) + ' "' + name(el) + '": text ' + cs.color + ' on ' + 'rgb(' + back.map(Math.round).join(', ') + ')');
  }
  return [...new Set(out)];
})()`;

/**
 * B-299-T02 (owner screenshot 2026-12-12: the Workshop toolbar's "Timeline" tooltip light on light in a dark theme):
 * every visible bx-icon-button's tooltip, shown as a hover shows it, has text and background at 4.5:1 or more. Bricks
 * draws the tip inverted (background --bx-text, text --bx-surface), so a component map that misses --bx-surface fails.
 */
const tipOffenders = (scope) => `(async () => {
  const rgba = (c) => { const m = c.match(/[\\d.]+/g) ?? ['0', '0', '0', '0']; return [+m[0], +m[1], +m[2], m[3] === undefined ? 1 : +m[3]]; };
  const lum = ([r, g, b]) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
  const buttons = [...document.querySelectorAll(${JSON.stringify(scope)} + ' bx-icon-button')].filter((b) => b.getClientRects().length);
  const out = [];
  for (const b of buttons) {
    b.dispatchEvent(new MouseEvent('mouseenter'));
    await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
    const tip = b.querySelector('[role="tooltip"]');
    if (tip && !tip.hidden) {
      const cs = getComputedStyle(tip), [bg, fg] = [rgba(cs.backgroundColor), rgba(cs.color)];
      const [hi, lo] = [lum(bg), lum(fg)].sort((x, y) => y - x);
      const ratio = (hi + 0.05) / (lo + 0.05);
      if (ratio < 4.5) out.push('tooltip "' + tip.textContent.trim() + '": text ' + cs.color + ' on ' + cs.backgroundColor + ' (' + ratio.toFixed(2) + ':1)');
    }
    b.dispatchEvent(new MouseEvent('mouseleave'));
  }
  return [...new Set(out)];
})()`;

test(
  'in every theme and accent in dark mode, no control is drawn lighter than its panel',
  { timeout: 600000 },
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-ctheme-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-ctheme-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const id = (n) => `F-001-T${String(n).padStart(2, '0')}`;
    const node = (n, over = {}) => ({
      id: `alpha:${id(n)}`,
      repo: 'alpha',
      stepId: id(n),
      parent: 'F-001',
      kind: 'step',
      title: `Invented step ${n}`,
      status: 'planned',
      state: 'available',
      areas: ['core'],
      area: 'core',
      remainingHours: 1,
      dependsOn: [],
      placement: n,
      source: { file: `docs/work/tasks/${id(n)}.json`, url: null },
      ...over,
    });
    const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
      version: 1,
      nodes: [
        ...Array.from({ length: 14 }, (_, i) => node(i + 1)),
        node(30, { state: 'locked', dependsOn: ['alpha:F-001-T01'] }),
        { ...node(40), title: 'Invented owner check', ownerKind: 'check', ownerHours: 0.25, agentHours: 0 },
      ],
      edges: [{ from: 'alpha:F-001-T01', to: 'alpha:F-001-T30', kind: 'dependency' }],
      repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
    });
    const r = spawnSync(
      process.execPath,
      ['src/cli.ts', 'queue', '1', 'freeze', ...Array.from({ length: 10 }, (_, i) => `alpha:${id(i + 1)}`)],
      { env: { ...process.env, NERV_HOME: home, NERV_PORT: '9' }, encoding: 'utf8' },
    );
    assert.equal(r.status, 0, r.stderr);
    const store = new Store(databasePath(home), undefined, { home });
    store.forecastSettings().save({ queues: 2, hoursPerDay: 4, night: { hours: 3, model: 'local' } });
    Object.assign(store, {
      liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
    });
    const token = 'c'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language: 'en', timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const click = (sel) => `document.querySelector('${sel}').click()`;
    const view = (v) => `document.querySelector('[data-testid="wg-view-${v}"] button').click()`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        await until(`!!document.querySelector('[data-testid="wg-view-graph"] button')`, 30000);
        /** @type {string[]} */
        const found = [];
        for (const look of LOOKS) {
          const look$ = `${look.theme} · ${look.mode} · ${look.accent}`;
          // the theme's colours as the browser writes them, so a hex token and a computed rgb() compare
          const tokens = await evaluate(`(() => {
          const d = document.createElement('i'); document.body.append(d);
          const out = ${JSON.stringify(Object.values(tokenStyle(look)))}.map((c) => { d.style.color = ''; d.style.color = c; return getComputedStyle(d).color; });
          d.remove(); return out;
        })()`);
          const check = async (where, scope) => {
            for (const o of await evaluate(offenders(scope, tokens))) found.push(`${look$} · ${where}: ${o}`);
            for (const o of await evaluate(tipOffenders(scope))) found.push(`${look$} · ${where}: ${o}`);
          };
          await evaluate(`localStorage.setItem('nerv.workspace.theme', ${JSON.stringify(JSON.stringify(look))})`);
          await page('Page.navigate', { url: origin + '/workshop' });
          await until(`!!document.querySelector('[data-testid="wg-view-graph"] button')`, 30000);
          await evaluate(click('[data-testid="li-tab-graph"]'));
          await evaluate(view('graph'));
          await until(`!!document.querySelector('[data-testid="wg-stage"]')`, 10000);
          await check('Graph', 'body');
          await evaluate(view('tree'));
          await until(`!!document.querySelector('[data-testid="wg-tree"]')`, 10000);
          await check('Tree', 'body');
          await evaluate(view('river'));
          await until(`!!document.querySelector('[data-testid="wg-river"] bx-river bx-batch-band')`, 10000);
          await until(`!!document.querySelector('[data-testid="rv-plan"] bx-calendar')`, 10000);
          await check('River with its plan column', 'body');
          await evaluate(`document.querySelector('[data-testid="wg-river"] [data-batch-id="q1-b1"] button').click()`);
          await until(`!!document.querySelector('[data-testid="rv-panel"] bx-step-card')`, 10000);
          await check('River group panel', 'body');
          // B-381: the River keeps the Workshop's view picker.
          await evaluate(view('timeline'));
          await until(`!!document.querySelector('nerv-timeline bx-calendar')`, 10000);
          await check('Timeline', 'body');
          await evaluate(click('[data-testid="li-tab-summary"]'));
          await until(`!!document.querySelector('nerv-summary-panel, [data-testid="li-summary"]')`, 10000);
          await check('Summary', 'body');
          await evaluate(click('[data-testid="li-tab-todo"]'));
          await until(`!!document.querySelector('[data-testid="wg-turn-now"], [data-testid="wg-list"]')`, 10000);
          await check('Your turn', 'body');
          // The dashboard (/full); the sign-in page at / comes before any theme and is not checked.
          await page('Page.navigate', { url: origin + '/full' });
          await until(`!!document.querySelector('nerv-dashboard main button')`, 30000);
          await check('Dashboard', 'body');
        }
        assert.deepEqual(found, [], found.join('\n'));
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
