// @ts-check
// F-178-T08: on a phone every panel shows its content. Bricks' card draws the panels' frame; with a Bricks that does
// not know `flow` the build passes and the Workshop's card is 2 px high with its content cut away. So this measures: at
// 390 px, under Simple and EVA, each panel with the shared frame is higher than its title line, ends below its last
// part, and a word inside it is really on the screen (elementFromPoint); the Workshop's four tabs also at 640 px and
// after a change of width across 641, and at 390 px with a search and a filter on, where a wide text must not widen the
// page. In Chrome (run `npm run build` first). Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { buildAgenda } from '../src/agenda.ts';
import { CodingJobs } from '../src/coding-job-runner.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';
import { browser, closeSearch } from './fixtures/browser.mjs';

/** Every component with the shared frame, read from the source: a new one must be on one of the pages below. */
const FRAMED = readdirSync('web/src', { recursive: true, encoding: 'utf8' })
  .filter((f) => f.endsWith('.ts'))
  .map((f) => readFileSync(join('web/src', f), 'utf8'))
  .filter((s) => /<bx-card\s[^>]*class="nerv-panel"/.test(s))
  .map((s) => /selector: '([^']+)'/.exec(s)?.[1] ?? '')
  .sort();

/** What is wrong with each framed panel on the page, by its component; [] when it shows its content. */
const PANELS = `(() => {
  const out = {};
  for (const card of document.querySelectorAll('.nerv-panel')) {
    if (!card.checkVisibility()) continue;
    const box = () => card.getBoundingClientRect(), bad = [], name = card.parentElement.localName;
    const body = card.querySelector(':scope > .bx-card > .bx-card-body'), head = card.querySelector(':scope > .bx-card > .bx-card-head');
    if (!body || !head) { out[name] = ['no head or body']; continue; }
    // A part that scrolls or clips inside itself hides its own rest; what counts for the card is that part.
    const free = [...body.querySelectorAll('*')].filter((e) => {
      if (!e.checkVisibility() || !e.getClientRects().length || getComputedStyle(e).position === 'absolute') return false;
      for (let p = e.parentElement; p && p !== body; p = p.parentElement) if (!p.classList.contains('bx-card-grow') && getComputedStyle(p).overflow !== 'visible') return false;
      return true;
    });
    const last = Math.max(...free.map((e) => e.getBoundingClientRect().bottom));
    if (box().height < head.getBoundingClientRect().height + 16) bad.push('only its title line: ' + Math.round(box().height) + ' px');
    if (innerWidth <= 640 && last > box().bottom + 1) bad.push('its content ends ' + Math.round(last - box().bottom) + ' px under it');
    const words = [...body.querySelectorAll('*')].filter((e) => e.checkVisibility() && e.getClientRects().length && [...e.childNodes].some((n) => n.nodeType === 3 && n.data.trim()));
    const shown = words.some((e) => {
      e.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
      const r = e.getClientRects()[0], hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return !!hit && card.contains(hit) && (e.contains(hit) || hit.contains(e));
    });
    if (!shown) bad.push('no word of it on the screen, of ' + words.length);
    out[name] = bad;
  }
  return out;
})()`;

test('F-178-T08: on a phone each panel is as high as its content and shows it', { timeout: 240_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'nerv-panels-phone-'));
  const webRoot = join(root, 'web');
  cpSync(resolve('dist/web/browser'), webRoot, { recursive: true });
  mkdirSync(join(root, '.ssh'));
  const sshConfig = join(root, '.ssh', 'config');
  writeFileSync(sshConfig, 'Host workbench\n  HostName 192.0.2.10\n  User maker\n');
  const repo = join(root, 'sample');
  let release = () => {};
  const store = new Store(join(root, 'nerv.db'), undefined, { home: root });
  /** @type {import('node:http').Server | undefined} */
  let server;
  try {
    const git = (/** @type {string[]} */ ...a) =>
      execFileSync('git', ['-C', repo, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...a]);
    execFileSync('git', ['init', '-q', '-b', 'main', repo]);
    writeFileSync(join(repo, 'a.txt'), '1\n');
    git('add', '.');
    git('commit', '-qm', 'a');
    const ago = (s) => new Date(Date.now() - s * 1000).toISOString();
    const DAY = ago(0).slice(0, 10);
    const step = (id, extra = {}) => ({
      id,
      repo: id.split(':')[0],
      stepId: id.split(':')[1],
      parent: `${id.split(':')[0]}:${id.split(':')[1].slice(0, 5)}`,
      kind: 'step',
      title: `Invented step ${id}`,
      state: 'available',
      areas: ['core'],
      area: 'core',
      remainingHours: 2,
      dependsOn: [],
      ...extra,
    });
    const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
      version: 1,
      nodes: [
        step('alpha:F-001-T01', { placement: 1, ownerKind: 'procedure', ownerHours: 0.25 }),
        step('alpha:F-001-T02', { placement: 2, dependsOn: ['alpha:F-001-T01'] }),
        step('alpha:F-001-T03', { placement: 3, dependsOn: ['alpha:F-001-T02'] }),
        step('beta:F-010-T01', { placement: 4 }),
      ],
      edges: [
        { from: 'alpha:F-001-T01', to: 'alpha:F-001-T02', crossRepo: false },
        { from: 'alpha:F-001-T02', to: 'alpha:F-001-T03', crossRepo: false },
      ],
      facets: { repos: ['alpha', 'beta'], lanes: ['agent'], areas: ['core'] },
      repos: [
        { id: 'alpha', emoji: '🚦', label: 'Alpha' },
        { id: 'beta', emoji: null, label: 'Beta' },
      ],
      criticalPath: [],
      totalHours: 8,
      partial: true,
      gaps: { recordsWithoutSteps: [], missingEstimate: [], danglingPrerequisites: [], brokenChains: [] },
    });
    const agenda = buildAgenda({ day: DAY, nodes: graph.nodes, merged: [{ repo: 'alpha', count: 3 }], jobs: [] });
    store.memory.add('Prefers tea in the morning', 'owner');
    const ready = { screen: 'http://127.0.0.1/', snapshot, unknown };
    const roster = [
      {
        id: 'ada',
        name: 'Ada',
        role: 'specialist',
        domain: 'notes',
        keywords: ['notes'],
        skills: [],
        tools: [],
        model: 'small:1b',
        route: 'local',
        memoryScope: 'notes',
        evaClass: 'eva-01',
        stage: 'prototype',
        version: 1,
      },
    ];
    const checked = ago(30),
      seen = ago(12);
    Object.assign(store, {
      modelUsage: async (b, l) => store.usage.page(b, l),
      lilith: {
        list: async () => store.memory.list(),
        episodes: async () => [
          {
            id: 'e1',
            since: '2026-12-01T08:00:00Z',
            until: '2026-12-02T10:05:00Z',
            summary: 'Planned the week',
            exchanges: 4,
            proposed: 1,
            created: '2026-12-02T10:05:00Z',
          },
        ],
      },
      agenda: () => ({ state: 'ready', agenda, repos: graph.repos, snapshot, commands: [] }),
      liveIndex: async () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot: checked, unknown: [] }),
      liveIndexGraph: () => ({ state: 'ready', ...ready, graph }),
      liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [] }),
      // Its status line is the longest there is: more results than shown, and a project left out.
      liveIndexSearch: (/** @type {string} */ words) => ({
        state: 'ready',
        hits: words.startsWith('nothing')
          ? []
          : [{ ref: 'beta:F-010-T01', kind: 'step', title: 'Invented step', snippet: 'Invented step' }],
        truncated: true,
        skipped: ['invented-project-one', 'invented-project-two'],
      }),
      bases: async () => [
        {
          baseId: 'NERV-01',
          name: 'Alpha',
          address: '192.0.2.1',
          fingerprint: 'abcdef0123456789',
          version: '1.482',
          status: 'enrolled',
          self: true,
          online: true,
          main: true,
          lastSeen: null,
          health: { state: 'ok', reasons: [] },
          channelFresh: true,
          channel: { mode: 'local', checkedAt: checked, api: { state: 'responding', at: checked } },
        },
        {
          baseId: 'NERV-02',
          name: 'Beta',
          address: '192.0.2.2',
          fingerprint: '9876543210fedcba',
          version: '1.401',
          status: 'enrolled',
          self: false,
          online: true,
          main: false,
          lastSeen: seen,
          health: { state: 'degraded', reasons: ['disk nearly full'] },
          channelFresh: false,
          channel: null,
        },
      ],
      evaInstances: async () => ({
        machines: [
          {
            machineId: 'm1',
            machineName: 'NERV-01',
            self: true,
            online: true,
            reported: true,
            limits: { instances: 4, memoryMb: 1024, modelSlots: 1 },
            instances: [{ jobId: 'job-1', evaClass: 'eva-01', pilot: 'ada', state: 'running', sortieId: 'S-1' }],
          },
        ],
      }),
      pilotRoster: () => roster,
      genericPilot: () => ({
        id: 'generic',
        name: 'Generic pilot',
        domain: '',
        keywords: [],
        model: 'mid:7b',
        stage: 'production',
      }),
      thinking: async () => [
        { id: 't1', pilot: 'Ada', role: 'consultant', model: 'small:1b', sortieId: 'abcd1234', startedAt: ago(5) },
      ],
      externalTools: async () => ({
        docs: [{ name: 'notes.read', source: 'notes', effect: 'read', version: '1234567890abcdef' }],
        byName: new Map([['notes.read', { eva: '01' }]]),
        suspended: [{ name: 'mail.send', why: 'Its definition changed since it was granted.' }],
      }),
    });
    store.sshHosts().save({ alias: 'workbench', label: 'Workbench' }, ['workbench']);
    const facts = store.ledger.openSortie('owner', 'Neutral facts', 'trusted');
    store.runAction(facts, { tool: 'memory.remember', args: { text: 'Ada likes tea' }, stage: 'prototype' });
    const errand = store.ledger.openSortie('owner', 'Neutral errand', 'trusted');
    store.runAction(errand, {
      tool: 'reminders.add',
      args: { title: 'Neutral reminder', due: '2099-01-01T08:00:00Z' },
      stage: 'prototype',
    });
    const held = new Promise((d) => (release = () => d(undefined)));
    const jobs = new CodingJobs({
      db: store.db,
      allowlist: () => [{ id: 'sample', localPath: repo, defaultBranch: 'main' }],
      runnerFor: () => async (folder, prompt) => {
        if (prompt.includes('invented-wait')) await held;
        writeFileSync(join(folder, 'b.txt'), 'x\n');
        execFileSync('git', ['-C', folder, 'add', '.']);
        execFileSync('git', [
          '-C',
          folder,
          '-c',
          'user.email=t@example.invalid',
          '-c',
          'user.name=t',
          'commit',
          '-qm',
          'b',
        ]);
        return { testPassed: true, testSummary: 'Reminders are listed by due day.', tokens: 96000, costUsd: 0 };
      },
      notify: () => {},
    });
    store.codingJobs = jobs;
    const jobSortie = store.ledger.openSortie('owner', 'Neutral job', 'trusted');
    const done = jobs.start(
      { repoId: 'sample', agent: 'claude', model: 'opus', prompt: 'Sort the reminders' },
      jobSortie,
    ).jobId;
    await jobs.settled(done);
    jobs.start({ repoId: 'sample', agent: 'claude', model: 'opus', prompt: 'invented-wait' }, jobSortie);

    const token = 's'.repeat(32);
    const http = makeServer(store, token, { webRoot, language: 'en', timeZone: 'Europe/Rome', sshConfig });
    server = http;
    await new Promise((d) => http.listen(0, '127.0.0.1', () => d(undefined)));
    const at = /** @type {import('node:net').AddressInfo} */ (http.address());
    const origin = `http://127.0.0.1:${at.port}`;
    const PAGES = /** @type {[string, string][]} */ ([
      [
        '/full',
        `document.querySelectorAll('.nerv-panel').length >= 20 && !!document.querySelector('.so-row') && document.querySelectorAll('.nd-card').length === 2 && !!document.querySelector('nerv-comms-panel bx-composer input') && !!document.querySelector('nerv-settings-panel input[type=number]') && !!document.querySelector('nerv-health-panel [data-row=update]') && !!document.querySelector('[data-base="NERV-02"]')`,
      ],
      ['/coding', `!!document.querySelector('nerv-coding-jobs-card .bx-card-body')`],
      ['/coding/jobs', `!!document.querySelector('nerv-jobs-list .bx-card-body')`],
      [`/coding/jobs/${done}`, `!!document.querySelector('nerv-job-page .bx-card-body')`],
      ['/gauntlet', `!!document.querySelector('nerv-gauntlet-panel .bx-card-body')`],
    ]);
    await browser(async ({ page, evaluate, until, errors }) => {
      const wait = (/** @type {number} */ ms) => new Promise((d) => setTimeout(d, ms));
      const size = async (/** @type {number} */ width) => {
        await page('Emulation.setDeviceMetricsOverride', {
          width,
          height: 844,
          deviceScaleFactor: 1,
          mobile: width < 641,
        });
        await wait(400);
      };
      const open = async (/** @type {string} */ path) => {
        const asked = await fetch(`${origin}/api/session/codes`, {
          method: 'POST',
          headers: { authorization: `Bearer ${token}` },
        });
        const { code } = /** @type {{ code: string }} */ (await asked.json());
        await page('Page.navigate', { url: `${origin}${path}#code=${code}` });
      };
      for (const theme of ['simple', 'eva']) {
        await size(390);
        await page('Page.navigate', { url: `${origin}/manifest.webmanifest` });
        await wait(100);
        const kept = JSON.stringify(JSON.stringify({ theme, mode: 'dark', accent: 'orange' }));
        await evaluate(`localStorage.setItem('nerv.workspace.theme', ${kept})`);
        const met = new Set();
        const good = async (/** @type {string} */ where) => {
          const found = /** @type {Record<string, string[]>} */ (await evaluate(PANELS));
          for (const name of Object.keys(found)) met.add(name);
          const bad = Object.entries(found).filter(([, why]) => why.length);
          assert.deepEqual(bad, [], `${where}, ${theme}: each panel shows its content`);
          return Object.keys(found).length;
        };
        await open('/workshop');
        await until(`!!document.querySelector('[data-testid="li-tab-todo"]')`, 30_000);
        await wait(800);
        for (const tab of ['graph', 'todo', 'order', 'summary']) {
          await evaluate(`document.querySelector('[data-testid="li-tab-${tab}"]').click()`);
          for (const width of [390, 640, 1100, 390]) {
            await size(width);
            assert.equal(await good(`Workshop, ${tab}, ${width} px`), 1);
            assert.ok(
              await evaluate(`document.documentElement.scrollWidth <= ${width + 1}`),
              `${tab}, ${width} px: too wide`,
            );
          }
        }
        // A search that finds a step, one that finds nothing, and a filter: each is no wider than the phone.
        const fits = async (/** @type {string} */ where) => {
          await wait(600);
          // Not innerWidth: a phone's grows with a page that is too wide.
          const wide = (await evaluate(`document.documentElement.scrollWidth`)) - 390;
          assert.ok(wide <= 1, `${where}, ${theme}: the page is ${wide} px wider than the phone`);
          assert.equal(await good(where), 1);
        };
        const type = (/** @type {string} */ words) =>
          evaluate(
            `(() => { const i = document.querySelector('[data-testid="li-search"] input[role="combobox"]'); i.value = ${JSON.stringify(words)}; i.dispatchEvent(new Event('input')); })()`,
          );
        for (const tab of ['graph', 'todo', 'order']) {
          await evaluate(`document.querySelector('[data-testid="li-tab-${tab}"]').click()`);
          for (const words of ['Invented step beta', 'nothing has these words']) {
            await type(words);
            await closeSearch(evaluate, until);
            await fits(`Workshop, ${tab}, searched "${words}"`);
          }
          await type('');
          await closeSearch(evaluate, until);
        }
        await evaluate(`document.querySelector('[data-testid="li-tab-graph"]').click()`);
        const goal = `document.querySelector('[data-testid="wg-filter-goal"] input[role="combobox"]')`;
        const goals = `document.querySelectorAll('[data-testid="wg-filter-goal"] [role="option"]')`;
        await until(`!!${goal}`, 5000);
        await evaluate(
          `(() => { const i = ${goal}; i.focus(); i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); })()`,
        );
        await until(`${goals}.length > 2`, 5000);
        await evaluate(`[...${goals}].at(-1).click()`);
        await until(`${goal}.value !== '' && !${goal}.value.startsWith('None')`, 5000);
        await fits('Workshop, a goal picked');
        for (const [path, ready] of PAGES) {
          await open(path);
          await until(ready, 30_000);
          await wait(800);
          assert.ok(await good(path), `${path} has a panel`);
        }
        assert.deepEqual([...met].sort(), FRAMED, 'every component with the frame was measured');
      }
      assert.deepEqual(errors, []);
    });
  } finally {
    release();
    await new Promise((d) => setTimeout(d, 1000));
    await new Promise((d) =>
      server ? (server.close(() => d(undefined)), server.closeAllConnections()) : d(undefined),
    );
    store.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
