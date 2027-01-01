// @ts-check
// F-256-T14: the live rules map on the Workshop's Summary tab, in Chrome (run `npm run build` first): a line per project
// with its counts, the CI of its main and how old the reading is; a line opens its rules with what stands behind each. A
// project that cannot be read says so, and the page is all green only when every project is. Italian and English; axe
// clean; phone width. Neutral invented data. NERV_SHOTS names a folder that keeps the pictures.
// F-256-T15: the Roles section after it: a line per role of src/keeper-duties.ts with what it does, who does it, and when
// it was last seen done or that it is open; an open one is never green, and times that cannot be read are said.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { limitReading, pullRequestLimits } from '../src/fixed-limits.ts';
import { DUTIES, looksAt, ROLES } from '../src/keeper-duties.ts';
import { KeeperStore } from '../src/keeper.ts';
import { ruleId } from '../tools/check-rules.mjs';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';
import { rulesClones } from './fixtures/rules-clones.ts';

/** A year is named only when it is another one: the test says none. */
const SINCE = `${new Date().getFullYear()}-12-28T12:00:00.000Z`;
const AXE = axeRun('[data-testid="sm-sec-rules"]', {});
const AXE_ROLES = axeRun('[data-testid="sm-sec-roles"]', {});
const CHECKED = 'Every lamp has a **switch**, and `npm test` presses it.';
const JUDGED = 'A lamp suits its room.';
// A long answer is cut in its cell and whole in its tip, so the rule keeps the width.
const REVIEWER = 'the independent reviewer of the pull request, who reads the plan of the hall';
const CUT = 'the independent reviewer of the pull request, w…';
const LATER = 'A cable is never longer than the hall it crosses, whatever the plan of the hall says about it.';

for (const [language, words] of /** @type {const} */ ([
  [
    'en',
    {
      tab: 'Summary',
      bad: 'Projects not green: 3 of 3.',
      good: 'All green: every rule of every project has a check or a person who decides.',
      green: 'Green',
      open: 'Open: 1',
      uncounted: 'Procedures not counted',
      unread: 'Not read',
      keeper: ['Keeper found: 2', 'Keeper has not read all', 'test coverage is measured'],
      finding: [
        'A built step waits for its look since 1 Dec: "Mend the invented lamp".',
        '28 Dec',
        'is at 8 of 10. When it is reached, the queues take no new step',
      ],
      procedures: 'Not counted yet',
      ci: 'Green, ',
      age: '5 min ago',
      kinds: ['Open step', 'Check', 'A person decides'],
      roles: {
        filled: 'Filled',
        open: 'Open',
        part: 'Part open',
        late: 'Late',
        unknown: 'Not known',
        unproven: 'Not proven',
        trouble: 'failed · since 28 Dec',
        nobody: 'Nobody yet',
        read: '1 of 3 projects',
        partly: 'Partly',
        stuck: 'Stuck',
        done: 'done',
        found: 'found 2',
        does: 'What it does:',
        failed: 'When each role was last done could not be read.',
        step: 'Open the step',
        never: 'Never:',
        why: 'Automatic landing is off',
        limit: 'Late after 3 hours without it.',
        reach: { lander: 'Each project', dispatcher: 'Each machine', kaji: 'All projects', reviewer: 'Each change' },
        when: { scheduler: 'All the time', kaji: 'Every week', owner: 'At an event' },
        held: {
          dispatcher: 'Refused without it',
          coordinator: 'Late is a finding',
          misato: 'Late is a finding',
          kaji: 'Not built',
        },
        day: 'Repairs in the last 24 hours, in every project: 12 of at most 12, 10.8 of at most 40 million tokens. Late looks at built steps among them: 1 of at most 2. None starts in a project with 5 open drafts or more. The rest waits for the next day. The next may start on ',
        places: 'At work now: 3 of 5 places. Coding jobs 2, of which repairs 1 (at most 3); reviews 1 (at most 2).',
        count: 'Open: 3 · Part open: 7 · Stuck: 1 · Not proven: 1 · Partly: 1 · Late: 1 · Not known: 1 · Filled: 6',
        outside: 'With what belongs to no project:',
      },
    },
  ],
  [
    'it',
    {
      tab: 'Riepilogo',
      bad: 'Progetti non verdi: 3 su 3.',
      good: 'Tutto verde: ogni regola di ogni progetto ha un controllo o una persona che decide.',
      green: 'Verde',
      open: 'Aperte: 1',
      uncounted: 'Procedure non contate',
      unread: 'Non letto',
      keeper: ['Il custode ha trovato: 2', 'Il custode non ha letto tutto', 'la copertura dei test è misurata'],
      finding: [
        'Un passo costruito aspetta di essere guardato dal 1 dic: "Mend the invented lamp".',
        '28 dic',
        'è a 8 su 10. Quando è raggiunto, le code non prendono altri passi',
      ],
      procedures: 'Non ancora contate',
      ci: 'Verde, ',
      age: '5 min fa',
      kinds: ['Passo aperto', 'Controllo', 'Decide una persona'],
      roles: {
        filled: 'Coperto',
        open: 'Aperto',
        part: 'Aperto in parte',
        late: 'In ritardo',
        unknown: 'Non noto',
        unproven: 'Non provato',
        trouble: 'non riuscito · dal giorno 28 dic',
        nobody: 'Ancora nessuno',
        read: 'letti 1 su 3',
        partly: 'In parte',
        stuck: 'Bloccato',
        done: 'fatto',
        found: 'trovati 2',
        does: 'Che cosa fa:',
        failed: 'Non è stato possibile leggere quando ogni ruolo è stato svolto.',
        step: 'Apri il passo',
        never: 'Mai:',
        why: 'L’integrazione automatica è spenta',
        limit: 'In ritardo dopo 3 ore senza.',
        reach: {
          lander: 'Ogni progetto',
          dispatcher: 'Ogni macchina',
          kaji: 'Tutti i progetti',
          reviewer: 'Ogni modifica',
        },
        when: { scheduler: 'Sempre', kaji: 'Ogni settimana', owner: 'A un evento' },
        held: {
          dispatcher: 'Ferma il lavoro',
          coordinator: 'Avvisa se tarda',
          misato: 'Avvisa se tarda',
          kaji: 'Da costruire',
        },
        day: 'Riparazioni nelle ultime 24 ore, in ogni progetto: 12 su al massimo 12, 10,8 milioni di token su al massimo 40. Di queste, controlli in ritardo di passi costruiti: 1 su al massimo 2. Nessuno parte in un progetto con 5 bozze aperte o più. Il resto aspetta il giorno dopo. La prossima può partire il ',
        places:
          'Al lavoro ora: 3 posti su 5. Job di codice 2, di cui riparazioni 1 (al massimo 3); revisioni 1 (al massimo 2).',
        count:
          'Aperto: 3 · Aperto in parte: 7 · Bloccato: 1 · Non provato: 1 · In parte: 1 · In ritardo: 1 · Non noto: 1 · Coperto: 6',
        outside: 'Con quello che non è di nessun progetto:',
      },
    },
  ],
])) {
  test(`the Summary's rules map says what stands behind every rule (${language})`, { timeout: 180000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-rules-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-rules-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const fixture = rulesClones();
    const files = (/** @type {object} */ later, open = 0, counted = true) => ({
      'AGENTS.md': `- ${CHECKED}\n- ${JUDGED}\n- ${LATER}\n`,
      'package.json': '{}',
      'tools/rules-enforced.json': JSON.stringify({
        open: 0,
        rules: { [ruleId(CHECKED)]: { by: 'check', check: 'check:lamps', proof: 'harness' } },
        ...(counted ? { procedures: {} } : {}),
      }),
      'docs/rules-enforced.json': JSON.stringify({
        open,
        rules: { [ruleId(JUDGED)]: { by: 'judgement', who: REVIEWER }, [ruleId(LATER)]: later },
      }),
    });
    const checked = { by: 'check', check: 'test/cable.test.ts', proof: 'test/cable.test.ts' };
    fixture.commit('alpha', files(checked, 0, false));
    fixture.commit('beta', files({ by: 'open', step: 'F-001-T01' }, 1));
    const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
      version: 1,
      // The step that a role waits for, as the roles' table names it.
      nodes: [
        {
          id: 'nerv:F-258-T09',
          repo: 'nerv',
          stepId: 'F-258-T09',
          parent: 'F-258',
          kind: 'step',
          title: 'Plant what repeats',
          status: 'planned',
          state: 'available',
          areas: [],
          area: null,
          placement: 1,
          remainingHours: 2,
          dependsOn: [],
          source: { file: 'docs/work/tasks/F-258-T09.json', url: null },
        },
      ],
      edges: [],
      repos: ['alpha', 'beta', 'gamma', 'nerv'].map((id) => ({
        id,
        emoji: null,
        label: id[0]?.toUpperCase() + id.slice(1),
      })),
    });
    const store = new Store(':memory:', undefined, { home });
    Object.assign(store, {
      liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
      liveIndexHealth: () => ({
        state: 'ready',
        projects: ['alpha', 'beta', 'gamma'].map((repo) => ({
          repo,
          harnessVersion: null,
          lastAudit: null,
          reviews: [],
          readAt: new Date(Date.now() - 5 * 60_000 - 5000).toISOString(),
          activities: [
            {
              kind: 'ci',
              last: '2026-12-29',
              next: null,
              state: 'fine',
              evidence: `https://github.com/voidbrain/${repo}/actions/runs/1`,
            },
          ],
        })),
      }),
    });
    const soon = new Date(Date.now() + 30 * 60_000).toISOString();
    const ago = (/** @type {number} */ minutes, result = 'done', read = 3, unread = 0) => {
      const at = new Date(Date.now() - minutes * 60_000 - 5000).toISOString();
      return { at, result, read, unread, found: result === 'found' ? 2 : 0, next: null, since: at };
    };
    const roleTimes = {
      places: {
        limit: 5,
        jobs: 2,
        repairs: 1,
        repairLimit: 3,
        reviews: 1,
        reviewLimit: 2,
        looks: { ran: 1, limit: 2 },
        day: { ran: 12, limit: 12, tokens: 10_800_000, tokenLimit: 40_000_000, full: true, next: soon },
      },
      roles: {
        ...Object.fromEntries(ROLES.filter((r) => r.seen).map((r) => [r.id, ago(5)])),
        harness: ago(5, 'partly', 1, 2),
        project: ago(5, 'found'),
        bricks: { ...ago(600), why: 'Automatic landing is off (config autoLand).' },
        scheduler: { ...ago(5), next: soon },
        // One that only wrote its start and its end, and one that hangs.
        'coding-pilots': ago(5, 'unproven', 0),
        'eva-machines': ago(90, 'stuck', 0),
        researcher: { ...ago(5, 'failed', 0), since: SINCE, why: 'GitHub did not answer' },
        owner: { at: null, result: null, read: 0, unread: 0, found: 0, next: null, since: null },
      },
      duties: Object.fromEntries(DUTIES.filter((d) => d.look).map((d) => [d.id, ago(5)])),
    };
    // The keeper found a late look and a limit that is near (F-256-T73) in Beta, and could not read one thing there; the
    // others are as they should be.
    const keepers = new KeeperStore(store.db);
    const keep = (/** @type {string} */ project, /** @type {object} */ other = {}) =>
      keepers.keep(
        project,
        { ...Object.fromEntries(looksAt(project).map((d) => [d.id, { found: [] }])), ...other },
        new Date(),
      );
    for (const project of ['alpha', 'gamma']) keep(project);
    keep('beta', {
      'late-looks': {
        found: [
          {
            subject: 'beta:F-001-T02',
            what: `A built step waits for its look since ${new Date().getFullYear()}-12-01: "Mend the invented lamp" (beta:F-001-T02).`,
            clears: 'invented',
            since: SINCE,
          },
        ],
      },
      'limits-near': limitReading(pullRequestLimits(), { open: 8 }),
      coverage: { unread: 'invented' },
    });
    Object.assign(store, { roleTimes: async () => roleTimes, laneDb: () => store.db });
    const token = 'm'.repeat(32);
    const server = makeServer(store, token, {
      webRoot: root,
      language,
      timeZone: 'Europe/Rome',
      indexClones: fixture.clones,
    });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const at = (/** @type {string} */ id) => `document.querySelector('[data-testid="${id}"]')`;
    const row = (/** @type {string} */ name) =>
      `[...${at('rm-projects')}.querySelectorAll('tbody tr')].find((r) => r.textContent.trim().startsWith('${name}'))`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const text = (/** @type {string} */ of) => evaluate(`${of}?.textContent.replace(/\\s+/g, ' ').trim() ?? ''`);
        const size = (/** @type {number} */ width, /** @type {number} */ height, mobile = false) =>
          page('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: mobile ? 2 : 1, mobile });
        const shot = async (/** @type {string} */ name, section = 'rules') => {
          if (!process.env.NERV_SHOTS) return;
          await evaluate(`${at(`sm-sec-${section}`)}.scrollIntoView({ block: 'start' })`);
          // A picture shows the colours at rest, not on their way from light to dark.
          await until(`document.getAnimations().every((a) => a.playState !== 'running')`, 5000);
          const { data } = await page('Page.captureScreenshot', { format: 'png' });
          const file = `${section}-map-${language}-${name}.png`;
          writeFileSync(join(process.env.NERV_SHOTS, file), Buffer.from(data, 'base64'));
        };
        const scheme = (/** @type {'light' | 'dark'} */ value) =>
          page('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value }] });
        await scheme('light');
        await size(1440, 1000);
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        await until(`${at('li-tab-summary')}?.textContent.trim() === ${JSON.stringify(words.tab)}`, 30000);
        await evaluate(`${at('li-tab-summary')}.click()`);
        await until(`${at('rm-projects')}?.querySelectorAll('tbody tr').length === 3`, 15000);

        assert.equal(await text(at('rm-all')), words.bad);
        const alpha = await text(row('Alpha'));
        for (const part of [words.uncounted, words.procedures, words.ci, words.age])
          assert.ok(alpha.includes(part), `${part} in "${alpha}"`);
        assert.ok(!alpha.replace(words.ci, '').includes(words.green), `not green while part is not counted: ${alpha}`);
        assert.ok((await text(row('Beta'))).includes(words.open));
        const gamma = await text(row('Gamma'));
        assert.ok(gamma.includes(words.unread), gamma);
        assert.doesNotMatch(gamma, /\b0\b/, 'a project that was not read has no number');
        assert.ok(!gamma.replace(words.ci, '').includes(words.green), `only its CI is green: ${gamma}`);
        assert.equal(
          await evaluate(`${row('Alpha')}.querySelector('a')?.href`),
          'https://github.com/voidbrain/alpha/actions/runs/1',
        );
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(AXE), { violations: [], undecided: [] }, 'axe, closed');

        // A line opens its rules, what is open first, each as plain words with what stands behind it.
        await evaluate(`${row('Beta')}.querySelector('button').click()`);
        await until(`${at('rm-rules')}?.querySelectorAll(':scope tbody tr').length === 3`, 5000);
        const rules = await evaluate(
          `[...${at('rm-rules')}.querySelectorAll(':scope tbody tr')].map((r) => [...r.children].map((c) => { const seen = c.cloneNode(true); seen.querySelectorAll('.bx-data-table-sr-only').forEach((x) => x.remove()); return seen.textContent.replace(/\\s+/g, ' ').trim(); }))`,
        );
        assert.deepEqual(
          rules.map((/** @type {string[]} */ r) => r.slice(0, 3)),
          [
            [LATER, words.kinds[0], 'F-001-T01'],
            ['Every lamp has a switch, and npm test presses it.', words.kinds[1], 'check:lamps'],
            [JUDGED, words.kinds[2], CUT],
          ],
        );
        const beta = await text(row('Beta'));
        for (const part of words.keeper.slice(0, 2)) assert.ok(beta.includes(part), `${part} in "${beta}"`);
        assert.ok(!alpha.includes(words.keeper[1]), alpha);
        for (const part of words.finding)
          assert.ok((await text(at('rm-findings'))).includes(part), `${part} in "${await text(at('rm-findings'))}"`);
        assert.ok((await text(at('rm-keeper-unread'))).includes(words.keeper[2]), await text(at('rm-keeper-unread')));
        assert.deepEqual(await evaluate(AXE), { violations: [], undecided: [] }, 'axe, open');
        await shot('desktop');

        // Why a project was not read stands in its panel.
        await evaluate(`${row('Gamma')}.querySelector('button').click()`);
        await until(`!!${at('rm-unread')}`, 5000);
        assert.match(await text(at('rm-unread')), /clone/);

        // A phone: the page does not scroll sideways, the table does inside itself.
        await size(390, 844, true);
        await evaluate(`${row('Beta')}.querySelector('button').click()`);
        await until(`!!${at('rm-rules')}`, 5000);
        assert.ok(
          await evaluate(
            `${at('sm-sec-rules')}.getBoundingClientRect().right <= innerWidth && document.documentElement.scrollWidth <= innerWidth`,
          ),
          'no sideways scroll at 390 px',
        );
        await shot('phone');

        // F-256-T15: the roles, drawn from the table: what is open first, and never green.
        await size(1440, 1000);
        const role = (/** @type {string} */ id) => {
          const name = ROLES.find((r) => r.id === id)?.name[language];
          return `[...${at('ro-roles')}.querySelectorAll('tbody tr')].find((r) => r.querySelector('button')?.textContent.trim() === ${JSON.stringify(name)})`;
        };
        await until(`${at('ro-roles')}?.querySelectorAll('tbody tr').length === ${ROLES.length}`, 5000);
        const said = words.roles;
        assert.equal(await text(at('ro-places')), said.places);
        assert.ok((await text(at('ro-day'))).startsWith(said.day), await text(at('ro-day')));
        const drawn = await text(at('ro-roles'));
        assert.doesNotMatch(drawn, /[A-Z]-\d{3}/, 'no record ID in the text');
        for (const r of ROLES.filter((x) => !x.by)) {
          const line = await text(role(r.id));
          for (const part of [said.open, said.nobody, said.step])
            assert.ok(line.includes(part), `${part} in "${line}"`);
          assert.ok(!line.includes(said.filled), line);
        }
        for (const [id, ...parts] of [
          ['project', said.filled, words.age, said.found],
          ['dispatcher', said.filled, said.done],
          ['harness', said.partly, said.read],
          ['bricks', said.late, said.why],
          ['owner', said.unknown],
          ['coding-pilots', said.unproven],
          ['eva-machines', said.stuck],
          ['misato', said.part, said.step],
          ['researcher', said.part, said.trouble],
        ])
          for (const part of parts) {
            const line = await text(role(/** @type {string} */ (id)));
            assert.ok(line.includes(/** @type {string} */ (part)), `${part} in "${line}"`);
          }
        for (const of of [said.reach, said.when, said.held])
          for (const [id, word] of Object.entries(of))
            assert.ok((await text(role(id))).includes(word), `${id}: ${word}`);
        assert.equal(await text(at('ro-all')), said.count);
        const beyond = `((t) => t.scrollWidth - t.clientWidth)(${at('ro-roles')}.querySelector('[role="region"]'))`;
        assert.equal(await evaluate(beyond), 0, 'every column is seen at 1440 px');
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(AXE_ROLES), { violations: [], undecided: [] }, 'axe, roles');
        await shot('desktop-light', 'roles');
        await scheme('dark');
        await shot('desktop-dark', 'roles');
        await scheme('light');

        // A role opens its duties, each with when it was last done.
        await evaluate(`${role('project-keeper')}.querySelector('button').click()`);
        const duties = DUTIES.filter((d) => d.role === 'project-keeper').length;
        await until(`${at('ro-duties')}?.querySelectorAll(':scope tbody tr').length === ${duties}`, 5000);
        assert.ok((await text(at('ro-never'))).startsWith(said.does));
        for (const part of [said.never, said.outside, said.limit])
          assert.ok((await text(at('ro-never'))).includes(part), part);
        assert.ok((await text(at('ro-duties'))).includes(words.age));
        assert.deepEqual(await evaluate(AXE_ROLES), { violations: [], undecided: [] }, 'axe, duties');
        await evaluate(`${at('ro-never')}.scrollIntoView({ block: 'center' })`);
        await shot('duties', 'roles');
        await size(390, 844, true);
        assert.ok(
          await evaluate(
            `${at('sm-sec-roles')}.getBoundingClientRect().right <= innerWidth && document.documentElement.scrollWidth <= innerWidth`,
          ),
          'no sideways scroll at 390 px',
        );
        await evaluate(`${role('project-keeper')}.querySelector('button').click()`);
        await until(`!${at('ro-duties')}`, 5000);
        await shot('phone-light', 'roles');
        await scheme('dark');
        await shot('phone-dark', 'roles');
        await scheme('light');

        // All green only once nothing is open; Refresh reads main again. Times that cannot be read are said.
        Object.assign(store, { roleTimes: undefined });
        await size(1440, 1000);
        fixture.commit('alpha', files(checked));
        fixture.commit('beta', files(checked));
        fixture.commit('gamma', files(checked));
        keep('beta');
        await evaluate(`${at('ws-refresh')}.querySelector('button').click()`);
        await until(
          `${at('rm-all')}?.textContent.replace(/\\s+/g, ' ').trim() === ${JSON.stringify(words.good)}`,
          15000,
        );
        await until(`!!${at('ro-failed')}`, 5000);
        assert.ok((await text(at('ro-failed'))).includes(said.failed));
        assert.ok((await text(role('project'))).includes(said.unknown));
        // Its step opens in the Workshop.
        await evaluate(`${role('kaji')}.querySelector('td:last-child button').click()`);
        await until(`document.getElementById('wg-panel-title')?.textContent.includes('Plant what repeats')`, 5000);
        // The one answer the page could not get is the one taken away above.
        assert.deepEqual(
          errors.filter((e) => !/404/.test(JSON.stringify(e))),
          [],
        );
      });
    } finally {
      await new Promise((done) => {
        server.close(() => done(undefined));
        server.closeAllConnections();
      });
      store.close();
      fixture.close();
      rmSync(root, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    }
  });
}
