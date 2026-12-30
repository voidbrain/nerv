// @ts-check
// F-130-T02: the Health section on /full joins the real service (makeServer over an in-memory store) and the production
// build (run `npm run build` first): the rows from GET /api/doctor, the diagnostics from GET /api/health/metrics, Run
// doctor's result and chat line, Italian and English, axe clean, no sideways scroll at 390 px. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { HealthSampleStore } from '../src/health-samples.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

/** F-256-T19: what the keeper of the machine read of two invented bases: one look good, one found, one late, one unread. */
const at = new Date(Date.now() - 5 * 60_000).toISOString();
const look = (kind, state, more = {}) => ({ kind, state, at, since: null, findings: [], ...more });
const MACHINES = [
  {
    base: 'NERV-11',
    here: true,
    looks: [
      look('machine-load', 'ok'),
      look('machine-disk', 'found', {
        findings: [{ what: '12.3 GB of the disk are free.', clears: '20 GB are free.', since: at }],
      }),
      look('machine-backups', 'late', { at: '2030-01-01T10:00:00.000Z' }),
      look('machine-restore', 'unproven', { why: 'Invented reason.' }),
    ],
  },
  { base: 'NERV-12', here: false, looks: [look('machine-load', 'unread', { at: null, why: 'Invented silence.' })] },
];

/** F-256-T18: two invented apps: one behind and not allowed, one whose update cannot be proven. */
const unit = (id, more = {}) => ({
  id,
  name: id,
  running: 'a'.repeat(40),
  newest: 'b'.repeat(40),
  behind: at,
  allowed: false,
  startable: true,
  hold: null,
  look: look('unit-version', 'ok'),
  last: null,
  ...more,
});
const UNITS = [
  unit('Oven', { hold: 'Invented hold.' }),
  unit('Lamp', { behind: null, last: { to: 'b'.repeat(40), state: 'done', why: null, proven: false } }),
];

const WORDS = {
  en: {
    allow: ['Allow', 'Do not allow'],
    notRuns: /but that is not what runs now/,
    looks: ['Good', 'To see', 'Late', 'Not proven', 'Not read'],
    notGood: 'Not good: 4 of 5.',
    db: 'Central Dogma (SQLite)',
    sample: 'Service sample',
    link: 'Link · NERV-02',
    chat: /^Doctor: .* · details in Health\.$/,
    refused: /telegram refused on 1 Jan 2030.*Replace the refused credential/,
    details: 'All the details',
    sections: [
      'Last Instrumentality run',
      'Prompt sizes (last day)',
      'Silent usage sources',
      'Desktop control',
      'MCP servers',
      'Coordinator epoch and fence',
    ],
  },
  it: {
    allow: ['Permetti', 'Non permettere'],
    notRuns: /ma ora non è quella in uso/,
    looks: ['A posto', 'Da vedere', 'In ritardo', 'Non provato', 'Non letto'],
    notGood: 'Non a posto: 4 su 5.',
    db: 'Central Dogma (SQLite)',
    sample: 'Campione del servizio',
    link: 'Collegamento · NERV-02',
    chat: /^Doctor: .* · dettagli in Salute\.$/,
    refused: /telegram rifiutata il 1 gen 2030.*Sostituisci la credenziale rifiutata/,
    details: 'Tutti i dettagli',
    sections: [
      "Ultima esecuzione dell'Instrumentality",
      'Dimensioni dei prompt (ultimo giorno)',
      "Fonti d'uso silenziose",
      'Controllo del desktop',
      'Server MCP',
      'Epoca e fence del Coordinator',
    ],
  },
};

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(
    `F-130-T02 join: the Health section reads the service's doctor and metrics (${language})`,
    { timeout: 180000 },
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'nerv-health-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-health-home-'));
      cpSync(resolve('dist/web/browser'), root, { recursive: true });
      writeFileSync(
        join(home, 'auth-failures.json'),
        JSON.stringify({ telegram: { failing: true, last: '2030-01-01T10:00:00.000Z', why: 'neutral reason' } }),
      );
      const store = new Store(':memory:', undefined, { home });
      new HealthSampleStore(store.db, { minIntervalMs: 100 }).record({
        sampledAtMs: Date.now(),
        rssBytes: 100 * 1024 * 1024,
        heapUsedBytes: 20 * 1024 * 1024,
        cpuUserUs: 100,
        cpuSystemUs: 50,
        eventLoopDelayMs: 3,
        pollCount: 4,
      });
      store.linkLoad.recordBytes('NERV-02', 512, 2048);
      const units = structuredClone(UNITS);
      const updater = {
        page: async () => units,
        unit: async (id) => ({ target: `app:${id}` }),
      };
      Object.assign(store, { machines: () => MACHINES, updater });
      let policy = { enabled: false, channels: [], targets: [] };
      const saveUpdatePolicy = (next) => {
        for (const u of units) u.allowed = next.targets.includes(`app:${u.id}`);
        return (policy = next);
      };
      const token = 'h'.repeat(32);
      const server = makeServer(store, token, {
        webRoot: root,
        language,
        timeZone: 'Europe/Rome',
        readUpdatePolicy: () => policy,
        saveUpdatePolicy,
      });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      const panel = `document.querySelector('nerv-health-panel')`;
      const w = WORDS[language];
      try {
        await browser(async ({ page, evaluate, until, errors }) => {
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.navigate', { url: origin + '/full#code=' + login.code });
          await until(`!!${panel}?.querySelector('[data-row="database"]')`, 30000);
          const row = (key) => `${panel}.querySelector('[data-row="${key}"]').textContent.replace(/\\s+/g, ' ').trim()`;
          const text = await evaluate(row('database'));
          assert.ok(text.startsWith(w.db), text);
          assert.match(text.slice(w.db.length), /^ ?✓ schema \d+ · ok$/);
          assert.match(await evaluate(row('pending')), / ?✓ 0$/);
          const credentials = await evaluate(row('credentials'));
          assert.match(credentials, w.refused);
          assert.doesNotMatch(credentials, /neutral reason/);
          await until(`${panel}.querySelectorAll('.diag-card').length === 2`, 10000);
          assert.deepEqual(
            await evaluate(`[...${panel}.querySelectorAll('.diag-card h3')].map((h) => h.textContent.trim())`),
            [w.sample, w.link],
          );
          // F-256-T19: the keeper of the machine: only the look that was read in time and found nothing is green.
          const looks = `${panel}.querySelector('nerv-machines-looks')`;
          await until(`${looks}?.querySelectorAll('tbody tr').length === 5`, 10000);
          assert.deepEqual(
            await evaluate(`[...${looks}.querySelectorAll('tbody tr')].map((r) => r.cells[2].textContent.trim())`),
            w.looks,
          );
          assert.equal(
            await evaluate(`${looks}.querySelector('[data-testid="ml-all"]').textContent.trim()`),
            w.notGood,
          );
          assert.match(await evaluate(`${looks}.querySelector('tbody').textContent`), /12\.3 GB.*Invented silence\./s);
          // F-256-T18: the versions that run; the owner's permission is pressed here and starts off.
          const versions = `${panel}.querySelector('nerv-versions-looks')`;
          await until(`${versions}?.querySelectorAll('tbody tr').length === 2`, 10000);
          const oven = `[...${versions}.querySelectorAll('tbody tr')].find((r) => r.textContent.includes('Oven'))`;
          assert.match(await evaluate(`${oven}.textContent`), /aaaaaaaaa.*bbbbbbbbb.*Invented hold\./s);
          assert.match(await evaluate(`${versions}.querySelector('tbody').textContent`), w.notRuns);
          const act = `[...${oven}.querySelectorAll('button')].find((b) => ${JSON.stringify(w.allow)}.includes(b.textContent.trim()))`;
          assert.equal(await evaluate(`${act}.textContent.trim()`), w.allow[0]);
          await evaluate(`${act}.click()`);
          await until(`${act}?.textContent.trim() === ${JSON.stringify(w.allow[1])}`, 10000);
          assert.deepEqual([policy.enabled, policy.targets], [true, ['app:Oven']]);
          await evaluate(`${panel}.querySelector('[data-testid="hl-run-doctor"] button').click()`);
          await until(`!!${panel}.querySelector('[data-testid="hl-chat-line"]')`, 10000);
          assert.match(
            await evaluate(`${panel}.querySelector('[data-testid="hl-chat-line"]').textContent.trim()`),
            w.chat,
          );
          // F-130-T47: "All the details" is folded until opened, then names each thing the other parts do not show.
          const details = `${panel}.querySelector('[data-testid="hl-details"] details')`;
          assert.equal(await evaluate(`${details}.open`), false, 'folded at first');
          assert.equal(await evaluate(`${details}.querySelector('summary').textContent.trim()`), w.details);
          await evaluate(`${details}.querySelector('summary').click()`);
          await until(`${details}.open`, 5000);
          assert.deepEqual(
            await evaluate(`[...${details}.querySelectorAll('[data-detail] h3')].map((h) => h.textContent.trim())`),
            w.sections,
          );
          assert.ok(
            (await evaluate(`${details}.querySelector('[data-detail="instrumentality"] pre').textContent.trim()`))
              .length > 0,
          );
          await evaluate(AXE_SOURCE);
          assert.deepEqual(await evaluate(axeRun('nerv-health-panel')), { violations: [], undecided: [] }, 'axe');
          await page('Emulation.setDeviceMetricsOverride', {
            width: 390,
            height: 844,
            deviceScaleFactor: 1,
            mobile: true,
          });
          await new Promise((done) => setTimeout(done, 300));
          assert.ok(
            await evaluate(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`),
            'no sideways scroll at 390 px',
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
