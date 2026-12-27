// @ts-check
// F-221-T03, F-174-T07: a server with real stored controls and invented queues for the tests of the queue buttons.
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../../src/store.ts';
import { makeServer } from '../../src/server.ts';
import { readWorkGraphAnswer } from '../../src/live-index.ts';

/**
 * @param {{ language: 'en' | 'it', queues?: number, health?: object[], more?: object, usageStore?: string }} o
 *   `health`: what NERV says of each queue now, a list the test may change; `more`: other parts of the store; `usageStore`:
 *   the folder of the providers' readings.
 */
export async function queueButtons({ language, queues = 2, health = [], more = {}, usageStore }) {
  const root = mkdtempSync(join(tmpdir(), 'nerv-qbuttons-web-'));
  const home = mkdtempSync(join(tmpdir(), 'nerv-qbuttons-home-'));
  cpSync(resolve('dist/web/browser'), root, { recursive: true });
  const node = (n) => ({
    id: `alpha:F-001-T0${n}`,
    repo: 'alpha',
    stepId: `F-001-T0${n}`,
    parent: 'F-001',
    kind: 'step',
    title: `Invented step ${n}`,
    state: 'available',
    areas: ['core'],
    area: 'core',
    placement: n,
    remainingHours: 2,
    dependsOn: [],
    category: 'code',
    source: { file: `docs/work/tasks/F-001-T0${n}.json`, url: null },
  });
  const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
    version: 1,
    nodes: [1, 2, 3, 4, 5, 6].map(node),
    edges: [],
    repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
  });
  const store = new Store(':memory:', undefined, { home });
  store.forecastSettings().save({ queues, hoursPerDay: 8 });
  store.queues().setNight(8, { runner: 'claude', model: 'default', from: '23:00', to: '06:00' });
  /** @type {[number | 'all', string][]} */
  const calls = [];
  const state = { refuse: false };
  Object.assign(store, {
    liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
    liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [] }),
    queueHealth: () => health,
    queueControls: () => store.queues().controls(),
    queueControl: async (queue, action) => {
      calls.push([queue, action]);
      if (state.refuse) throw new Error('Refused in this test.');
      const kept = store.queues();
      if (queue !== 'all') kept.setControl(queue, { pause: 'paused', stop: 'stopped', resume: null }[action]);
      else if (action === 'pause') kept.pauseAll();
      else kept.resumeAll();
      return store.queues().controls();
    },
    ...more,
  });
  const token = 'q'.repeat(32);
  const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome', usageStore });
  await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
  const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
  return {
    calls,
    state,
    store,
    /** The address of `path`, signed in. */
    address: async (path) => {
      const login = await (
        await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
      ).json();
      return `${origin}${path}#code=${login.code}`;
    },
    close: async () => {
      await new Promise((done) => {
        server.close(() => done(undefined));
        server.closeAllConnections();
      });
      store.close();
      for (const d of [root, home]) rmSync(d, { recursive: true, force: true });
    },
  };
}

/** Saves what the page shows as a picture when NERV_SHOTS names a folder. */
export async function shot(page, name) {
  if (!process.env.NERV_SHOTS) return;
  const { writeFileSync } = await import('node:fs');
  const { data } = await page('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(process.env.NERV_SHOTS, name + '.png'), Buffer.from(data, 'base64'));
}
