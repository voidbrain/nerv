// @ts-check
// F-174-T75: the Coding page's windows move over the whole page below the header, in Chrome (run `npm run build`
// first) with a stand-in terminal host: dragged above the section and kept after a reload, stopped at the header,
// empty space passes clicks through, new windows and presets leave the controls free, fixed windows stay while the
// page scrolls, nothing is fixed at 700 px, and axe is clean in light and dark themes. Invented text only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';
import { readTerminalLayout, saveTerminalLayout } from '../src/terminal-layout.ts';
import { Terminals } from '../src/terminals.ts';
import { AXE_SOURCE, axeRun, textContrast } from './fixtures/axe.mjs';
import { browser } from './fixtures/browser.mjs';

const NO_FINDINGS = { violations: [], undecided: [] };
const TOKEN = 'k'.repeat(32);

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`Coding page windows move over the whole page (${language})`, { timeout: 180000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-over-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-over-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const store = new Store(':memory:', undefined, { home });
    const jobs = [
      {
        jobId: 'job-01',
        worktreeJob: 'job-01',
        repoId: 'relay',
        agent: 'claude',
        model: null,
        stepId: 'F-900-T01',
        started: '2026-12-23T08:00:00.000Z',
        state: 'completed',
      },
    ];
    Object.assign(store, { codingJobList: async () => jobs });
    /** @type {(e: import('../src/terminals.ts').HostEvent) => void} */
    let say = () => {};
    const terminals = new Terminals({
      folders: () => [
        { id: 'home', label: '~', path: home },
        { id: 'relay/fix-1', label: 'relay · fix-1', path: home, repo: '/invented/relay' },
      ],
      record: { open: async () => 'sortie', close: async () => {} },
      layouts: {
        read: async (device) => readTerminalLayout(store.db, device),
        save: async (device, windows) => saveTerminalLayout(store.db, device, windows),
      },
      guard: (command) => command,
      hasProgram: () => true,
      commands: { used: async () => [], use: async () => {} },
      startHost: (hear) => {
        say = hear;
        return {
          send: (m) => {
            if (m.type === 'endAll') return;
            const { id } = m;
            queueMicrotask(() => {
              if (m.type === 'open') {
                hear({ type: 'opened', id });
                hear({ type: 'data', id, data: Buffer.from('\x1b[?2004hready> ') });
              } else if (m.type === 'input') hear({ type: 'data', id, data: Buffer.from(m.data) });
              else if (m.type === 'close') hear({ type: 'exit', id, code: 0 });
            });
          },
          stop: async () => hear({ type: 'gone' }),
        };
      },
    });
    const server = makeServer(store, TOKEN, { webRoot: root, language, timeZone: 'Europe/Rome', terminals });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const port = /** @type {import('node:net').AddressInfo} */ (server.address()).port;
    const origin = `http://127.0.0.1:${port}`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const signIn = async () => {
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + TOKEN },
            })
          ).json();
          await page('Page.navigate', { url: 'about:blank' });
          await page('Page.navigate', { url: origin + '/coding#code=' + login.code });
        };
        const mouse = async (/** @type {string} */ type, /** @type {number} */ x, /** @type {number} */ y) =>
          page('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: 1, clickCount: 1 });
        const press = (/** @type {string} */ id) =>
          evaluate(
            `(() => { const e = document.querySelector('[data-testid="${id}"]'); (e.querySelector('button') ?? e).click(); })()`,
          );
        const setSize = (/** @type {number} */ width, /** @type {number} */ height) =>
          page('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
        const kept = () => readTerminalLayout(store.db, 'dashboard');
        const windows = `[...document.querySelectorAll('.bx-wl-window')]`;
        let marks = 0;
        const drawn = async () => {
          const mark = `[drawn ${++marks}]`;
          for (const { id } of (await terminals.list()).terminals)
            say({ type: 'data', id, data: Buffer.from(`\r\n${mark}`) });
          await until(
            `(() => {
              const shown = [...document.querySelectorAll('nerv-terminals-panel .xterm-rows')].filter((x) => x.checkVisibility());
              return shown.length > 0 && shown.every((x) => x.textContent.includes(${JSON.stringify(mark)}));
            })()`,
            30000,
          );
        };
        const controlsClear = async (/** @type {string} */ label) => {
          const box = await evaluate(`(() => {
            const hide = document.querySelector('[data-testid="tm-hide"]').getBoundingClientRect();
            const open = document.querySelector('[data-testid="tm-open"]').getBoundingClientRect();
            const tops = ${windows}.map((w) => w.getBoundingClientRect().top);
            return { hideBottom: hide.bottom, openBottom: open.bottom, minTop: Math.min(...tops) };
          })()`);
          assert.ok(
            box.minTop >= box.hideBottom - 1,
            `${label}: windows clear the hide button (${box.minTop} >= ${box.hideBottom})`,
          );
          assert.ok(
            box.minTop >= box.openBottom - 1,
            `${label}: windows clear the launch buttons (${box.minTop} >= ${box.openBottom})`,
          );
        };

        await setSize(1440, 900);
        await signIn();
        await until(
          `!!document.querySelector('[data-testid="tm-open"]') && !!document.querySelector('[data-job="job-01"]')`,
          30000,
        );

        // Open first window: area is fixed below the header, section has no tall empty box, and controls stay free.
        await press('tm-open');
        await until(`!!document.querySelector('[data-testid="tm-screen"] .xterm-rows')`, 30000);
        await until(`document.querySelector('bx-window-layout')?.classList.contains('bx-wl-over-page')`, 5000);
        const geometry = await evaluate(`(() => {
          const head = document.querySelector('header.dash-head').getBoundingClientRect();
          const area = document.getElementById('tm-windows');
          const rect = area.getBoundingClientRect();
          const slot = document.querySelector('.area-slot').getBoundingClientRect();
          const panel = document.querySelector('nerv-terminals-panel').getBoundingClientRect();
          return {
            position: getComputedStyle(area).position,
            headBottom: head.bottom,
            top: rect.top,
            left: rect.left,
            right: rect.right,
            bottom: rect.bottom,
            innerWidth: window.innerWidth,
            innerHeight: window.innerHeight,
            slotHeight: slot.height,
            panelHeight: panel.height,
          };
        })()`);
        assert.equal(geometry.position, 'fixed');
        assert.ok(geometry.top >= geometry.headBottom - 1, 'area starts at or below the header');
        assert.equal(Math.round(geometry.left), 0, 'area starts at the viewport left edge');
        assert.equal(Math.round(geometry.right), geometry.innerWidth, 'area spans the viewport width');
        assert.equal(Math.round(geometry.bottom), geometry.innerHeight, 'area reaches the viewport bottom');
        assert.equal(geometry.slotHeight, 0, 'section keeps no tall empty box for the windows');
        assert.ok(geometry.panelHeight < 280, `panel stays compact (${geometry.panelHeight}px)`);
        await controlsClear('first window');

        // Open a second window and check every preset leaves the hide and launch buttons free.
        await press('tm-open');
        await until(`${windows}.length === 2`, 20000);
        await controlsClear('second window');
        for (const preset of /** @type {const} */ (['one', 'side', 'grid'])) {
          await evaluate(`document.querySelector('[data-preset="${preset}"] button').click()`);
          await new Promise((done) => setTimeout(done, 100));
          await controlsClear(`preset ${preset}`);
        }

        // Drag the first window upward above the section into the header: it rises above the bar and stops at the header.
        const drag = await evaluate(`(() => {
          const title = ${windows}[0].querySelector('.bx-wl-title').getBoundingClientRect();
          const head = document.querySelector('header.dash-head').getBoundingClientRect();
          const hide = document.querySelector('[data-testid="tm-hide"]').getBoundingClientRect();
          return {
            x: title.left + 80,
            y: title.top + title.height / 2,
            headBottom: head.bottom,
            hideBottom: hide.bottom,
          };
        })()`);
        await mouse('mousePressed', drag.x, drag.y);
        for (const step of [0.33, 0.66, 1]) {
          await mouse('mouseMoved', drag.x, drag.y + (10 - drag.y) * step);
        }
        await mouse('mouseReleased', drag.x, 10);
        await new Promise((done) => setTimeout(done, 200));
        const afterDrag = await evaluate(`(() => {
          const r = ${windows}[0].getBoundingClientRect();
          const head = document.querySelector('header.dash-head').getBoundingClientRect();
          return { top: r.top, headBottom: head.bottom };
        })()`);
        assert.ok(
          afterDrag.top < drag.hideBottom - 10,
          `window moved above the controls (${afterDrag.top} < ${drag.hideBottom})`,
        );
        assert.ok(
          afterDrag.top >= afterDrag.headBottom - 1,
          `window stopped at the header (${afterDrag.top} >= ${afterDrag.headBottom})`,
        );
        for (let i = 0; i < 60 && Math.abs((kept()[0]?.y ?? 1) - 0) > 0.01; i++)
          await new Promise((done) => setTimeout(done, 50));
        const savedBeforeReload = kept();
        assert.ok(savedBeforeReload[0].y < 0.02, 'dragged position above the section is saved');

        // Reload: the dragged window stays above the section and the saved layout is not rewritten on load.
        await signIn();
        await until(`${windows}.length === 2`, 30000);
        // B-626: the header's last parts may still arrive; between their arrival and the next frame nothing is laid out.
        await evaluate(
          `new Promise((done) => requestAnimationFrame(() => { const c = new MessageChannel(); c.port1.onmessage = () => done(true); c.port2.postMessage(0); }))`,
        );
        const afterReload = await evaluate(`(() => {
          const r = ${windows}[0].getBoundingClientRect();
          const head = document.querySelector('header.dash-head').getBoundingClientRect();
          const hide = document.querySelector('[data-testid="tm-hide"]').getBoundingClientRect();
          return { top: r.top, headBottom: head.bottom, hideBottom: hide.bottom };
        })()`);
        assert.ok(afterReload.top < afterReload.hideBottom - 10, 'reloaded window stays above the section');
        assert.ok(afterReload.top >= afterReload.headBottom - 1, 'reloaded window stays below the header');
        // B-626: a header that grows takes the windows along in the same frame. This observer comes after the page's own,
        // so it runs in the frame in which the header grew, before that frame is painted.
        const grown = await evaluate(`new Promise((done) => {
          const head = document.querySelector('header.dash-head');
          const before = head.getBoundingClientRect().bottom;
          const seen = new ResizeObserver(() => {
            const headBottom = head.getBoundingClientRect().bottom;
            if (headBottom < before + 30) return;
            seen.disconnect();
            const top = ${windows}[0].getBoundingClientRect().top;
            head.style.minBlockSize = '';
            done({ top, headBottom });
          });
          seen.observe(head);
          head.style.minBlockSize = before + 40 + 'px';
        })`);
        assert.ok(
          grown.top >= grown.headBottom - 1,
          `window follows the header in the same frame (${grown.top} >= ${grown.headBottom})`,
        );
        await new Promise((done) => setTimeout(done, 1200));
        assert.deepEqual(kept(), savedBeforeReload, 'saved layout is not rewritten until the owner moves something');

        // Place the windows on the right half so the left page content lies behind an empty part of the fixed area.
        const ids = kept().map((w) => w.id);
        saveTerminalLayout(store.db, 'dashboard', [
          { id: ids[0], folder: 'home', x: 0.55, y: 0.25, width: 0.45, height: 0.35 },
          { id: ids[1], folder: 'home', x: 0.55, y: 0.6, width: 0.45, height: 0.4 },
        ]);
        await signIn();
        await until(`${windows}.length === 2`, 30000);

        // Press a button on the page behind an empty part of the window area: the click passes through and toggles it.
        const jobBtn = await evaluate(`(() => {
          const b = document.querySelector('[data-job="job-01"] bx-button.toggle button');
          const r = b.getBoundingClientRect();
          const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          return {
            x: r.left + r.width / 2,
            y: r.top + r.height / 2,
            expanded: b.getAttribute('aria-expanded'),
            hitsButton: hit === b || b.contains(hit),
          };
        })()`);
        const turned = jobBtn.expanded === 'true' ? 'false' : 'true';
        assert.equal(jobBtn.hitsButton, true, 'empty part of window area lets hit-testing reach the page behind');
        await mouse('mousePressed', jobBtn.x, jobBtn.y);
        await mouse('mouseReleased', jobBtn.x, jobBtn.y);
        await until(
          `document.querySelector('[data-job="job-01"] bx-button.toggle button')?.getAttribute('aria-expanded') === '${turned}'`,
          5000,
        );
        // And back.
        await mouse('mousePressed', jobBtn.x, jobBtn.y);
        await mouse('mouseReleased', jobBtn.x, jobBtn.y);
        await until(
          `document.querySelector('[data-job="job-01"] bx-button.toggle button')?.getAttribute('aria-expanded') === '${jobBtn.expanded}'`,
          5000,
        );

        // The corner chat button stays pressable even when a window covers the bottom-right corner behind it.
        const fab = await evaluate(`(() => {
          const b = document.querySelector('.bx-chat-fab');
          const r = b.getBoundingClientRect();
          const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          return { hitsFab: hit === b || b.contains(hit) };
        })()`);
        assert.equal(fab.hitsFab, true, 'chat button stays above windows and pressable');

        // Page scrolls while fixed windows stay put.
        const beforeScroll = await evaluate(`(() => {
          document.body.style.minHeight = '1800px';
          scrollTo(0, 0);
          return ${windows}[0].getBoundingClientRect().top;
        })()`);
        const afterScroll = await evaluate(`(() => {
          scrollTo(0, 220);
          return { scrollY: window.scrollY, top: ${windows}[0].getBoundingClientRect().top };
        })()`);
        assert.ok(afterScroll.scrollY >= 100, `page scrolled (${afterScroll.scrollY})`);
        assert.ok(
          Math.abs(afterScroll.top - beforeScroll) <= 1,
          `fixed window stayed put on scroll (${beforeScroll} vs ${afterScroll.top})`,
        );
        await evaluate(`document.body.style.minHeight = ''; scrollTo(0, 0)`);

        // When the header wraps on a narrower desktop width, the window area's top follows it.
        await setSize(820, 900);
        await until(
          `(() => {
            const head = document.querySelector('header.dash-head').getBoundingClientRect();
            const area = document.getElementById('tm-windows').getBoundingClientRect();
            return head.bottom > ${geometry.headBottom} + 4 && area.top >= head.bottom - 1;
          })()`,
          5000,
        );
        await setSize(1440, 900);
        await until(`Math.round(document.getElementById('tm-windows').getBoundingClientRect().width) === 1440`, 5000);

        // Axe in both dark and light themes with fixed windows open.
        const measured = {
          '.xterm-rows': 'measured with textContrast below',
          '.xterm-accessibility': 'the transparent copy of the rows for screen readers',
          '.bx-wl-title': 'measured with textContrast below',
        };
        await evaluate(AXE_SOURCE);
        for (const mode of /** @type {const} */ (['dark', 'light'])) {
          await evaluate(`(() => {
            const sel = [...document.querySelectorAll('nerv-display-controls select')].find((s) =>
              s.querySelector('option[value="light"]'),
            );
            sel.value = ${JSON.stringify(mode)};
            sel.dispatchEvent(new Event('change', { bubbles: true }));
          })()`);
          await until(`document.documentElement.style.colorScheme === ${JSON.stringify(mode)}`, 5000);
          await drawn();
          assert.deepEqual(await evaluate(axeRun(undefined, measured)), NO_FINDINGS, `axe whole page (${mode})`);
          assert.deepEqual(
            await evaluate(textContrast('nerv-terminals-panel :is(.xterm-rows, .bx-wl-title)')),
            [],
            `terminal text contrast (${mode})`,
          );
        }

        // At 700 px width nothing is fixed and overPage is off.
        await setSize(700, 844);
        await until(`document.querySelectorAll('nerv-terminals-panel [role="tab"]').length === 2`, 10000);
        const narrow = await evaluate(`(() => {
          const area = document.getElementById('tm-windows');
          const wl = document.querySelector('bx-window-layout');
          return {
            position: getComputedStyle(area).position,
            overPage: wl.classList.contains('bx-wl-over-page'),
          };
        })()`);
        assert.notEqual(narrow.position, 'fixed', 'at 700 px the area is not fixed');
        assert.equal(narrow.overPage, false, 'at 700 px overPage is off');
        assert.deepEqual(errors, [], 'no page errors');
      });
    } finally {
      await terminals.stop();
      await new Promise((done) => {
        server.close(() => done(undefined));
        server.closeAllConnections();
      });
      store.close();
      for (const d of [root, home]) rmSync(d, { recursive: true, force: true });
    }
  });
}
