// @ts-check
// The live-shaped River fixture of the mock suites (F-181-T33, B-361): real store batches with running steps and an
// owner check, a landed train and a landing one with their PRs, a queue set for later. Neutral invented data.
import { measuredSteps } from './measured-steps.mjs';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../../src/store.ts';
import { databasePath } from '../../src/config.ts';
import { makeServer } from '../../src/server.ts';
import { readWorkGraphAnswer } from '../../src/live-index.ts';
import { queueCommands } from './queue-commands.mjs';

/**
 * F-238-T07: opens every card, as the toolbar's Stack all does; the River itself opens compact.
 * @param {{ evaluate: Function, until: Function }} b
 */
export async function stackAll({ evaluate, until }) {
  await until(`!!document.querySelector('[data-testid="wg-river"] bx-batch-band')`, 15000);
  const all = `document.querySelector('[data-testid="rv-stack-all"]')`;
  const closed = `[...document.querySelectorAll('[data-testid="wg-river"] :is(.bx-bb-stack-toggle, .bx-lb-stack)[aria-pressed="false"]')]`;
  // Under 900 px Stack all is in the ⋯ menu: there each card's own button.
  if (await evaluate(`!${all}`)) await evaluate(`${closed}.forEach((x) => x.click())`);
  else if ((await evaluate(`${all}.getAttribute('aria-pressed')`)) !== 'true') await evaluate(`${all}.click()`);
  await until(`${closed}.every((x) => x.closest('[data-zone="past"]'))`, 5000);
}

/**
 * In the page: `held` keeps the reads whose path has it until `letGo()`; `refresh()` runs the River's 30 s timer.
 * `watchNow()` gives the now line's top at every painted frame until `stopNow()`.
 */
export const GATE = `(() => {
  const real = fetch, timer = setInterval, every = [];
  let open; const gate = new Promise((done) => { open = done; });
  window.letGo = () => open();
  window.refresh = () => every.forEach((f) => f());
  window.fetch = async (...a) => {
    const url = String(a[0]?.url ?? a[0]), held = sessionStorage.getItem('held');
    if (held && url.includes(held)) await gate;
    return real(...a);
  };
  window.setInterval = (f, ms, ...a) => { if (ms === 30000) every.push(f); return timer(f, ms, ...a); };
  let tops = null;
  window.watchNow = () => {
    tops = [];
    const look = () => {
      if (!tops) return;
      const line = document.querySelector('[data-testid="wg-river"] .bx-rv-now');
      if (line) tops.push(line.getBoundingClientRect().top);
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  };
  window.stopNow = () => { const seen = tops; tops = null; return seen; };
})();`;

/**
 * Serves the built Workshop on the fixture; `open` logs a page in and shows the River.
 * @param {{ language: 'en' | 'it', clock: string, past?: (now: number) => object[], setup?: (store: Store) => void, prs?: object[], implemented?: number[], landers?: object[], trains?: (at: (min: number) => string) => object[], repos?: { id: string, emoji: string, label: string }[], batches?: string[][], titles?: string[], later?: boolean, landingRead?: () => object | null | Promise<object>, openPrs?: Record<string, number[]>, dependsOn?: Record<string, string[]>, nightRun?: number[], checked?: number[], night?: boolean, owners?: Record<number, string>, tiers?: Record<number, 'small' | 'middle' | 'strong'> }} o
 *   `past` (F-181-T31): the store's past batches, from the page's time; `setup` (B-435-T02): more queue state, after
 *   the fixture's own; `prs` (F-238-T02): the Landing zone's PRs, as src/step-landing.ts reads them; `implemented`
 *   (F-238-T02): the steps (by number) whose PR is open, so their batch is drawn Finished on its lane; F-238-T04:
 *   `landers` (the running ones), `trains` (in place of the two below), `repos` (the first is alpha; each other has 20
 *   steps, of F-002, F-003 and so on), `batches` (the batches of the queues after the second) and `titles` (the steps' titles, in
 *   turn), `later` (false: no queue set for later); F-241-T08: `openPrs` (each step's open PRs, by its id);
 *   F-238-T11: `dependsOn` (what a step still needs, by its id); F-181-T15: `nightRun` (the steps, by number, that run
 *   at night); F-238-T15: `night` (false: no night queue, which is queue 8); F-178-T12: `owners` (the kind of each owner
 *   step, by number); F-181-T38: `checked` (the steps, by number, that are owner checks already done);
 *   F-185-T25: `tiers` (a step's model tier, by number).
 */
export async function riverMock({
  language,
  clock,
  past,
  setup,
  prs = [],
  implemented = [],
  landers = [],
  trains,
  repos = [{ id: 'alpha', emoji: '🅰', label: 'Alpha' }],
  batches = [],
  titles,
  later = true,
  landingRead,
  openPrs = {},
  dependsOn = {},
  nightRun = [],
  night = true,
  owners = {},
  checked = [],
  tiers = {},
}) {
  const root = mkdtempSync(join(tmpdir(), 'nerv-river-mock-web-'));
  const home = mkdtempSync(join(tmpdir(), 'nerv-river-mock-home-'));
  cpSync(resolve('dist/web/browser'), root, { recursive: true });
  const id = (/** @type {number} */ n) => `F-001-T${String(n).padStart(2, '0')}`;
  const node = (/** @type {number} */ n, over = {}) => ({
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
    category: nightRun.includes(n) ? 'night-run' : n === 12 ? 'docs' : n === 6 ? null : 'code',
    dependsOn: [],
    placement: n,
    source: { file: `docs/work/tasks/${id(n)}.json`, url: null },
    ...over,
  });
  const claim = { owner: 'agent-x', since: new Date().toISOString(), expires: null };
  const nodes = Array.from({ length: 100 }, (_, i) =>
    i === 3 || i === 13
      ? node(i + 1, { claim })
      : i === 5
        ? node(i + 1, { title: 'Invented owner check', ownerKind: 'check', ownerHours: 0.5, agentHours: 0 })
        : owners[i + 1]
          ? node(i + 1, { title: `Invented ${owners[i + 1]}`, ownerKind: owners[i + 1], ownerHours: 0.5, agentHours: 0 })
          : checked.includes(i + 1)
            ? node(i + 1, { status: 'done', state: 'done', remainingHours: 0, ownerKind: 'check', agentHours: 0 })
            : node(i + 1, implemented.includes(i + 1) ? { status: 'implemented' } : {}),
  );
  for (const [i, { id: repo }] of repos.slice(1).entries())
    for (let n = 1; n <= 20; n++) {
      const stepId = id(n).replace('F-001', `F-00${i + 2}`);
      nodes.push(
        node(n, {
          id: `${repo}:${stepId}`,
          stepId,
          parent: `F-00${i + 2}`,
          repo,
          category: 'code',
          source: { file: `docs/work/tasks/${stepId}.json`, url: null },
          ...(n === 3 ? { claim } : {}),
        }),
      );
    }
  for (const n of nodes)
    Object.assign(n, { prs: (openPrs[n.id] ?? []).map((number) => ({ number, state: 'open', ci: null })) });
  for (const n of nodes)
    if (dependsOn[n.id]) Object.assign(n, { dependsOn: dependsOn[n.id], state: 'locked', agentReady: false });
  for (const [n, tier] of Object.entries(tiers)) Object.assign(nodes[Number(n) - 1], { tier });
  if (titles) nodes.forEach((n, i) => (n.title = titles[i % titles.length]));
  const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
    version: 1,
    nodes: [...measuredSteps(), ...nodes],
    edges: [],
    repos,
  });
  queueCommands({
    home,
    clock,
    commands: [
      ['1', 'freeze', ...Array.from({ length: 10 }, (_, i) => `alpha:${id(i + 1)}`)],
      ...[1, 2, 3].map((n) => ['1', 'done', `alpha:${id(n)}`, '--pr', '9']),
      ['2', 'freeze', ...Array.from({ length: 10 }, (_, i) => `alpha:${id(i + 11)}`)],
    ],
  });
  // Each a start of its own, as before: with three or more in one list the process was killed on the owner's Mac.
  batches.forEach((steps, i) => queueCommands({ home, clock, commands: [[String(3 + i), 'freeze', ...steps]] }));
  const store = new Store(databasePath(home), undefined, { home });
  store.forecastSettings().save({
    queues: 2 + batches.length,
    hoursPerDay: 4,
    runs: [
      { runner: 'claude', model: 'default', start: 'now' },
      { runner: 'antigravity', model: 'default', start: 'now' },
      ...batches.map((_, i) => ({ runner: i % 2 ? 'claude' : 'codex', model: 'default', start: 'now' })),
      ...(later ? [{ runner: 'claude', model: 'default', start: Date.now() + 14 * 3_600_000 }] : []),
    ],
  });
  // F-170-T15: the night queue lives in the queue state, not the settings: two drafted steps, one hour a night.
  if (night) {
    store.queues().setNight(8, { runner: 'claude', from: '23:00', to: '00:00' });
    store.queues().addDraft(8, `alpha:${id(60)}`);
    store.queues().addDraft(8, `alpha:${id(61)}`);
  }
  setup?.(store);
  const at = (/** @type {number} */ min) => new Date(Date.now() - min * 60_000).toISOString();
  Object.assign(store, {
    ...(past ? { queuePast: () => past(Date.now()) } : {}),
    // F-164-T93: each queue's one stored control, as the service's supervisor keeps it (no supervisor runs here).
    queueControls: () => store.queues().controls(),
    queueControl: async (/** @type {number} */ queue, /** @type {'pause' | 'stop' | 'resume' | 'remove'} */ action) => {
      if (action === 'remove') store.queues().remove(queue);
      else store.queues().setControl(queue, action === 'resume' ? null : action === 'pause' ? 'paused' : 'stopped');
      return store.queues().controls();
    },
    liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
    ...(trains ? { liveIndexLanding: async () => ({ state: 'ready', hours: 0.5 }) } : {}),
    // `landingRead`: what the Landing zone's read answers in place of its lists; null: the lists; a throw: HTTP 500.
    landingZone: async () => (await landingRead?.()) ?? ({
      state: 'ready',
      prs,
      landers,
      trains: trains?.(at) ?? [
        {
          repo: 'alpha',
          number: 71,
          members: [66, 68],
          checks: 'passed',
          failed: [],
          landed: true,
          mergedAt: at(170),
          startedAt: at(200),
          prs: [
            { number: 66, title: 'Queue A batch 12', checks: 'passed', merged: true },
            { number: 68, title: 'Records', checks: 'passed', merged: true },
          ],
        },
        {
          repo: 'alpha',
          number: 78,
          members: [73, 76, 77],
          checks: 'running',
          failed: [],
          landed: false,
          mergedAt: null,
          startedAt: at(20),
          prs: [
            { number: 73, title: 'Queue B batch 6', checks: 'passed', merged: true },
            { number: 76, title: 'Records', checks: 'running', merged: false },
            { number: 77, title: 'Queue A batch 13', checks: 'waiting', merged: false },
          ],
        },
      ],
    }),
  });
  const token = 'k'.repeat(32);
  const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
  await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
  const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
  return {
    /**
     * Logs the browser in, opens the Workshop and shows the River once its bands and Landing cells are drawn.
     * @param {{ page: Function, evaluate: Function, until: Function }} b
     * @param {string} [held] B-535: the reads whose path has it wait, for a page that gates its fetches.
     */
    async open({ page, evaluate, until }, held = '') {
      const login = await (
        await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
      ).json();
      await page('Page.navigate', { url: 'about:blank' });
      await page('Page.addScriptToEvaluateOnNewDocument', { source: clock });
      if (held) {
        await page('Page.navigate', { url: origin + '/manifest.webmanifest' });
        await evaluate(`sessionStorage.setItem('held', ${JSON.stringify(held)})`);
      }
      await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
      await until(`!!document.querySelector('[data-testid="wg-view-river"] button')`, 30000);
      await until(`document.documentElement.lang === '${language}'`, 10000);
      await evaluate(`document.querySelector('[data-testid="wg-view-river"] button').click()`);
      await until(`!!document.querySelector('[data-testid="wg-river"] bx-river bx-batch-band')`, 10000);
    },
    /** F-164-T93: the queues' stored controls, without their times. */
    controls() {
      return store
        .queues()
        .controls()
        .map(({ since: _since, ...c }) => c);
    },
    /** F-185-T33: the saved forecast settings. */
    settings() {
      return store.forecastSettings().get();
    },
    close() {
      server.close();
      rmSync(root, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    },
  };
}

/** What each queue's bands say, with the words of their labels. */
export const BANDS = `Object.fromEntries([...document.querySelectorAll('[data-testid="wg-river"] bx-batch-band')].map((b) => [
  b.dataset.batchId,
  [b.textContent, ...[...b.querySelectorAll('[aria-label]')].map((x) => x.getAttribute('aria-label'))].join(' | '),
]))`;
