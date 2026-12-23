// @ts-check
// F-170-T06: the header shows each provider's allowance windows as Bricks ring meters (letter inside, share used,
// even-pace tick, tone), each named in words, with the snapshot's age; Italian and English, axe clean, and no
// sideways scroll at 390 px. In Chrome (run `npm run build` first). Neutral invented snapshots in a throwaway store.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { QueueGrants } from '../src/queue-grants.ts';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun, textContrast } from './fixtures/axe.mjs';
import { tokenStyle } from '../src/dashboard-theme.ts';

const WORDS = {
  en: {
    week: /^Claude week: 27% used, \d+% expected by now, resets /,
    rings: 'Agent usage',
    noLimit: ['Antigravity no limit known', 'Qwen cloud plan, limit unknown'],
    limitHit: /^limit hit .+ \d\d:\d\d, reset unknown$/,
  },
  it: {
    week: /^Claude settimana: 27% usato, \d+% previsto a questo punto, si azzera /,
    rings: 'Uso degli agenti',
    noLimit: ['Antigravity nessun limite noto', 'Qwen piano cloud, limite sconosciuto'],
    limitHit: /^limite raggiunto .+ \d\d:\d\d, ripristino sconosciuto$/,
  },
};

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`the header shows a ring per allowance window, named in words (${language})`, { timeout: 180000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-usage-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-usage-home-'));
    const usage = mkdtempSync(join(tmpdir(), 'nerv-usage-store-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    mkdirSync(join(usage, 'allowances'));
    const now = Date.now();
    const at = (minutes) => new Date(now + minutes * 60000).toISOString();
    writeFileSync(
      join(usage, 'allowances', 'a'.repeat(64) + '.json'),
      JSON.stringify({
        version: 1,
        source: 'test',
        eventId: 'e1',
        provider: 'claude',
        observedAt: at(-5),
        buckets: [
          { bucket: 'five_hour', usedPercent: 90, windowMinutes: 300, resetsAt: at(150) },
          { bucket: 'seven_day', usedPercent: 27, windowMinutes: 10080, resetsAt: at(3 * 1440) },
        ],
      }),
    );
    const store = new Store(':memory:', undefined, { home });
    // B-512-T01: a Codex queue job that failed on its usage limit, with no Codex snapshot.
    new QueueGrants(store.db);
    store.db
      .prepare(
        "INSERT INTO queue_jobs(queue, batch, step, job_id, runner, model, state, round, started, ended, cause) VALUES(1, 1, 's', 'j', 'codex', 'default', 'failed', 1, ?, ?, 'quota')",
      )
      .run(at(-3), at(-2));
    const token = 'r'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome', usageStore: usage });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const rings = `[...document.querySelectorAll('[data-testid="usage-rings"] bx-ring-meter')]`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        await until(`${rings}.length === 2`, 30000);
        const w = WORDS[language];
        await until(
          `document.querySelector('[data-testid="usage-rings"]').getAttribute('aria-label') === ${JSON.stringify(w.rings)}`,
          10000,
        );
        assert.deepEqual(await evaluate(`${rings}.map((r) => r.textContent.trim().charAt(0))`), ['S', 'W']);
        // Each ring is named in words: which window, the share used, the even pace and the reset.
        const names = await evaluate(
          `${rings}.map((r) => r.querySelector('[aria-label]')?.getAttribute('aria-label') ?? r.getAttribute('aria-label') ?? '')`,
        );
        assert.match(names[1], w.week);
        // B-439-T02: each ring shows when it resets and the time left; the age in minutes is gone.
        const left = await evaluate(
          `[...document.querySelectorAll('[data-testid="usage-reset"]')].map((e) => e.textContent.trim())`,
        );
        assert.match(left[0], /^↻ 2h (29|30)m$/);
        assert.match(left[1], /^↻ 2d 23h$/);
        assert.match(
          await evaluate(`document.querySelector('[data-testid="usage-reset"]').title`),
          language === 'en' ? /^resets / : /^si azzera /,
        );
        // B-439-T04: the backend's noLimit runners reach the header, one line each, beside the rings.
        assert.deepEqual(
          await evaluate(
            `[...document.querySelectorAll('[data-testid="usage-no-limit"]')].map((li) => [...li.children].map((c) => c.textContent.trim()).join(' '))`,
          ),
          w.noLimit,
        );
        assert.match(
          await evaluate(`document.querySelector('[data-testid="usage-limit-hit"]').textContent.trim()`),
          w.limitHit,
        );
        await evaluate(AXE_SOURCE);
        // axe cannot decide a one-letter text; the letters' contrast is measured instead.
        assert.deepEqual(
          await evaluate(axeRun('nerv-usage-rings', { 'bx-ring-meter': 'measured by textContrast below' })),
          { violations: [], undecided: [] },
          'axe',
        );
        assert.deepEqual(
          await evaluate(textContrast('nerv-usage-rings bx-ring-meter .bx-ring-meter-text')),
          [],
          'letters readable',
        );
        await page('Emulation.setDeviceMetricsOverride', {
          width: 390,
          height: 844,
          deviceScaleFactor: 1,
          mobile: true,
        });
        await new Promise((done) => setTimeout(done, 300));
        assert.ok(
          await evaluate(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`),
          'no sideways scroll at 390 px, the two no-limit lines included',
        );
        assert.deepEqual(errors, [], 'no page errors');
      });
    } finally {
      await new Promise((done) => {
        server.close(() => done(undefined));
        server.closeAllConnections();
      });
      store.close();
      for (const d of [root, home, usage]) rmSync(d, { recursive: true, force: true });
    }
  });
}

// B-515 (owner 2026-12-21, a week at 64% used drawn nearly full and white: "64% is fine but ring is not"): the filled
// arc is the share used and the tick the even pace, and the rest of the ring takes the theme's own border colour, so
// it never reads as filled. In both themes, dark and light.
test(
  'a week 64% used fills 64% of its ring, and the rest stays the theme border colour',
  { timeout: 180000 },
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-usage-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-usage-home-'));
    const usage = mkdtempSync(join(tmpdir(), 'nerv-usage-store-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    mkdirSync(join(usage, 'allowances'));
    const now = Date.now();
    writeFileSync(
      join(usage, 'allowances', 'c'.repeat(64) + '.json'),
      JSON.stringify({
        version: 1,
        source: 'test',
        eventId: 'e3',
        provider: 'claude',
        observedAt: new Date(now - 5 * 60000).toISOString(),
        // 80% of the week is gone, so the even pace is 80%.
        buckets: [
          {
            bucket: 'seven_day',
            usedPercent: 64,
            windowMinutes: 10080,
            resetsAt: new Date(now + 0.2 * 10080 * 60000).toISOString(),
          },
        ],
      }),
    );
    const store = new Store(':memory:', undefined, { home });
    const token = 'r'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, timeZone: 'Europe/Rome', usageStore: usage });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        const ring = `document.querySelector('[data-testid="usage-rings"] bx-ring-meter')`;
        await until(`!!${ring}`, 30000);
        for (const theme of /** @type {const} */ (['simple', 'eva']))
          for (const mode of /** @type {const} */ (['dark', 'light'])) {
            const look = { theme, mode, accent: /** @type {const} */ ('blue') };
            await evaluate(`localStorage.setItem('nerv.workspace.theme', ${JSON.stringify(JSON.stringify(look))})`);
            await page('Page.reload', {});
            await until(`!!${ring}?.querySelector('.bx-ring-meter-mark')`, 30000);
            const tokens = tokenStyle(look);
            const drawn = await evaluate(`(() => {
              const ring = ${ring};
              const part = (name) => ring.querySelector('.bx-ring-meter-' + name);
              const colour = (value) => {
                const probe = document.body.appendChild(document.createElement('i'));
                probe.style.color = value;
                const c = getComputedStyle(probe).color;
                probe.remove();
                return c;
              };
              return {
                arc: part('arc').getAttribute('stroke-dasharray'),
                tick: Number(part('mark').getAttribute('transform').match(/rotate\\(([\\d.]+)/)[1]),
                track: getComputedStyle(part('track')).stroke,
                mark: getComputedStyle(part('mark')).stroke,
                border: colour(${JSON.stringify(tokens['--border'])}),
                text: colour(${JSON.stringify(tokens['--text'])}),
              };
            })()`);
            const where = `${theme} · ${mode}`;
            assert.equal(drawn.arc, '64 100', `${where}: the arc is the share used`);
            assert.equal(drawn.tick, 288, `${where}: the tick sits at 80%`);
            assert.equal(
              drawn.track,
              drawn.border,
              `${where}: the unused part of the ring is the theme's border colour`,
            );
            assert.equal(drawn.mark, drawn.text, `${where}: the tick is the theme's text colour`);
          }
        assert.deepEqual(errors, [], 'no page errors');
      });
    } finally {
      await new Promise((done) => {
        server.close(() => done(undefined));
        server.closeAllConnections();
      });
      store.close();
      for (const d of [root, home, usage]) rmSync(d, { recursive: true, force: true });
    }
  },
);

// B-439-T01: a reading older than its window is shown as "no reading since <date>", never as rings with a percentage.
for (const language of /** @type {const} */ (['en', 'it'])) {
  test(
    `the header says no reading since a date for a weeks-old snapshot, with no ring (${language})`,
    { timeout: 180000 },
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'nerv-usage-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-usage-home-'));
      const usage = mkdtempSync(join(tmpdir(), 'nerv-usage-store-'));
      cpSync(resolve('dist/web/browser'), root, { recursive: true });
      mkdirSync(join(usage, 'allowances'));
      const day = 86400000;
      const old = Date.now() - 30 * day;
      writeFileSync(
        join(usage, 'allowances', 'b'.repeat(64) + '.json'),
        JSON.stringify({
          version: 1,
          source: 'test',
          eventId: 'e2',
          provider: 'claude',
          observedAt: new Date(old).toISOString(),
          buckets: [
            {
              bucket: 'five_hour',
              usedPercent: 90,
              windowMinutes: 300,
              resetsAt: new Date(old + 3 * 3600000).toISOString(),
            },
            {
              bucket: 'seven_day',
              usedPercent: 27,
              windowMinutes: 10080,
              resetsAt: new Date(old + 3 * day).toISOString(),
            },
          ],
        }),
      );
      const store = new Store(':memory:', undefined, { home });
      const token = 'r'.repeat(32);
      const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome', usageStore: usage });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      try {
        await browser(async ({ page, evaluate, until, errors }) => {
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
          const word = language === 'en' ? 'no reading since ' : 'nessuna lettura dal ';
          await until(
            `document.querySelector('[data-testid="usage-stale"]')?.textContent.startsWith(${JSON.stringify(word)})`,
            30000,
          );
          const text = await evaluate(`document.querySelector('[data-testid="usage-stale"]').textContent`);
          assert.match(text, language === 'en' ? /^no reading since / : /^nessuna lettura dal /);
          assert.equal(
            await evaluate(`document.querySelectorAll('[data-testid="usage-rings"] bx-ring-meter').length`),
            0,
            'no ring for a stale reading',
          );
          assert.deepEqual(errors, [], 'no page errors');
        });
      } finally {
        await new Promise((done) => {
          server.close(() => done(undefined));
          server.closeAllConnections();
        });
        store.close();
        for (const d of [root, home, usage]) rmSync(d, { recursive: true, force: true });
      }
    },
  );
}

// B-439-T09: Antigravity's reading in the data home (as src/agy-usage.ts keeps it) is drawn as S and W for Gemini, with
// the Claude and GPT windows under its name; signed out, the header says no limit known and why.
for (const language of /** @type {const} */ (['en', 'it'])) {
  test(
    `the header shows Antigravity's two windows, or why it has none (${language})`,
    { timeout: 180000 },
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'nerv-usage-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-usage-home-'));
      cpSync(resolve('dist/web/browser'), root, { recursive: true });
      const at = (/** @type {number} */ minutes) => new Date(Date.now() + minutes * 60000).toISOString();
      const bucket = (/** @type {[string, number, number, string | null]} */ ...[id, used, minutes, reset]) => ({
        bucket: id,
        usedPercent: used,
        windowMinutes: minutes,
        resetsAt: reset,
      });
      const keep = (/** @type {string} */ state, /** @type {unknown[]} */ snapshots) =>
        writeFileSync(join(home, 'antigravity-usage.json'), JSON.stringify({ state, snapshots }));
      keep('ok', [
        {
          version: 1,
          provider: 'antigravity',
          observedAt: at(-2),
          buckets: [bucket('gemini-5h', 12, 300, at(150.5)), bucket('gemini-weekly', 34, 10080, at(3 * 1440 + 0.5))],
        },
        {
          version: 1,
          provider: 'antigravity-others',
          observedAt: at(-2),
          buckets: [bucket('3p-5h', 5, 300, null)],
          unknown: [{ bucket: '3p-weekly', windowMinutes: 10080, resetsAt: at(3000) }],
        },
      ]);
      const store = new Store(':memory:', undefined, { home });
      const token = 'r'.repeat(32);
      const server = makeServer(store, token, {
        webRoot: root,
        language,
        timeZone: 'Europe/Rome',
        usageStore: join(home, 'none'),
      });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      const item = '[data-testid="usage-provider"][data-provider="antigravity"]';
      try {
        await browser(async ({ page, evaluate, until, errors }) => {
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
          const others =
            language === 'en'
              ? ['Claude and GPT models 5-hour session: 5% used', 'Claude and GPT models week: not known']
              : ['Modelli Claude e GPT sessione di 5 ore: 5% usato', 'Modelli Claude e GPT settimana: non nota'];
          await until(`!!document.querySelector('${item} button.name')`, 30000);
          // By keyboard and by touch, as the rings' own details: a button that opens them.
          const panel = `document.querySelector('${item} bx-popover')`;
          assert.equal(await evaluate(`${panel}.hidden`), true);
          await evaluate(`document.querySelector('${item} button.name').focus()`);
          for (const type of ['keyDown', 'keyUp'])
            await page('Input.dispatchKeyEvent', {
              type,
              key: 'Enter',
              code: 'Enter',
              windowsVirtualKeyCode: 13,
              ...(type === 'keyDown' ? { text: '\r' } : {}),
            });
          await until(`!${panel}.hidden`);
          // The language arrives with the settings, after the first drawing.
          await until(
            `JSON.stringify([...${panel}.querySelectorAll('p')].map((e) => e.textContent.trim().split(', ')[0])) === ${JSON.stringify(JSON.stringify(others))}`,
          );
          assert.equal(
            await evaluate(`document.querySelector('${item} button.name').getAttribute('aria-expanded')`),
            'true',
          );
          const phone = (/** @type {boolean} */ on) =>
            page(
              on ? 'Emulation.setDeviceMetricsOverride' : 'Emulation.clearDeviceMetricsOverride',
              on ? { width: 390, height: 844, deviceScaleFactor: 1, mobile: true } : {},
            );
          await phone(true);
          await new Promise((done) => setTimeout(done, 300));
          assert.ok(
            await evaluate(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`),
            'no sideways scroll at 390 px with the windows open',
          );
          // Antigravity last on its line, between phone and desktop: the panel opens inside the right edge.
          await evaluate(`document.querySelector('${item} button.name').click()`);
          await page('Emulation.setDeviceMetricsOverride', {
            width: 800,
            height: 844,
            deviceScaleFactor: 1,
            mobile: false,
          });
          await evaluate(
            `document.querySelector('${item}').style.marginInlineStart = (document.documentElement.clientWidth - 40 - document.querySelector('${item}').getBoundingClientRect().right) + 'px'`,
          );
          await evaluate(`document.querySelector('${item} button.name').click()`);
          await until(`!${panel}.hidden`);
          assert.ok(
            await evaluate(
              `(({ left, right }) => left >= 0 && right <= document.documentElement.clientWidth)(${panel}.getBoundingClientRect())`,
            ),
            'the windows open inside the screen at 800 px',
          );
          await phone(false);
          assert.deepEqual(
            await evaluate(
              `[...document.querySelectorAll('${item} bx-ring-meter')].map((r) => r.textContent.trim()[0])`,
            ),
            ['S', 'W'],
          );
          const resets = await evaluate(
            `[...document.querySelectorAll('${item} [data-testid="usage-reset"]')].map((e) => e.textContent.trim())`,
          );
          assert.match(resets[0], /^↻ 2h (29|30)m$/);
          assert.match(resets[1], /^↻ (3d|2d 23h)/);
          // agy gave the week's reset and no share: it may be used up, so it is not known and never 0%.
          keep('ok', [
            {
              version: 1,
              provider: 'antigravity',
              observedAt: at(-1),
              buckets: [bucket('gemini-5h', 12, 300, at(150.5))],
              unknown: [{ bucket: 'gemini-weekly', windowMinutes: 10080, resetsAt: at(3000) }],
            },
          ]);
          await page('Page.reload');
          await until(
            `document.querySelector('${item} [data-testid="usage-unknown"]')?.textContent.trim() === ${JSON.stringify(language === 'en' ? 'not known' : 'non nota')}`,
            30000,
          );
          keep('signed-out', []);
          await page('Page.reload');
          const none =
            language === 'en'
              ? 'no limit known: agy is signed out'
              : 'nessun limite noto: agy non ha un accesso attivo';
          await until(
            `document.querySelector('[data-testid="usage-no-limit"][data-provider="antigravity"] .age')?.textContent.trim() === ${JSON.stringify(none)}`,
            30000,
          );
          await phone(true);
          await new Promise((done) => setTimeout(done, 300));
          assert.ok(
            await evaluate(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`),
            'no sideways scroll at 390 px with the reason',
          );
          assert.deepEqual(errors, [], 'no page errors');
        });
      } finally {
        await new Promise((done) => {
          server.close(() => done(undefined));
          server.closeAllConnections();
        });
        store.close();
        for (const d of [root, home]) rmSync(d, { recursive: true, force: true });
      }
    },
  );
}
