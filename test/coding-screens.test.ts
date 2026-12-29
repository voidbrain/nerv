// F-174-T46: the Coding page's layout, kept for each device and each set of screens. Invented windows only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { validateParams } from '../src/rpc.ts';
import {
  MAX_SCREEN_SETS,
  changeSavedWindow,
  forgetUnpairedLayouts,
  readLayoutChange,
  readTerminalLayout,
  saveTerminalLayout,
  terminalLayoutSchema,
} from '../src/terminal-layout.ts';
import { terminalCalls } from '../src/terminal-calls.ts';
import type { SavedWindow } from '../src/terminal-view.ts';
import { FILES_IDS } from '../src/terminal-windows.ts';
import { atKeptPlaces, screenSet, withOwn } from '../web/src/screen-set.ts';
import { saveCoding } from '../web/src/own-window-layout.ts';
import { setup } from './fixtures/watch-runtime.ts';

const id = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const at = (n: number, x = 0, more: Partial<SavedWindow> = {}): SavedWindow => ({
  id: id(n),
  folder: 'home',
  x,
  y: 0,
  width: 0.5,
  height: 1,
  ...more,
});
const tree = (folder: string, x = 0): SavedWindow => ({ ...at(1, x), id: FILES_IDS[0]!, folder, show: 'files' });
const DESK = '1728x1117-extended';
const SECOND = '2560x1440-extended';
const LAPTOP = '1728x1117';
function database() {
  const db = new DatabaseSync(':memory:');
  terminalLayoutSchema(db);
  return db;
}

test('the set is the size of the screen the page is on and whether there are more, never the size of its window', () => {
  assert.equal(screenSet({ width: 1728, height: 1117, isExtended: false }), LAPTOP);
  assert.equal(screenSet({ width: 1728, height: 1117, isExtended: true }), DESK);
  assert.equal(screenSet({ width: 2560, height: 1440, isExtended: true }), SECOND);
  // A browser that does not tell whether there are more.
  assert.equal(screenSet({ width: 1728, height: 1117 }), LAPTOP);
  assert.equal(screenSet({ width: 1512.4, height: 982 }), '1512x982');
  assert.equal(screenSet(undefined), '', 'no screen, no set');
});

test('each set of screens gets its own layout back, and a new one starts from the last', () => {
  const db = database();
  // As kept before there were sets.
  saveTerminalLayout(db, 'dashboard', [at(1), at(2, 0.5)]);
  assert.deepEqual(readTerminalLayout(db, 'dashboard', { screens: DESK }), [at(1), at(2, 0.5)]);
  assert.deepEqual(readTerminalLayout(db, 'dashboard', { screens: DESK, exact: true }), [], 'none of its own yet');

  saveTerminalLayout(db, 'dashboard', [at(1), at(2, 0.5)], DESK);
  saveTerminalLayout(db, 'dashboard', [at(1, 0.5), at(2)], LAPTOP);
  assert.deepEqual(readTerminalLayout(db, 'dashboard', { screens: DESK }), [at(1), at(2, 0.5)]);
  assert.deepEqual(readTerminalLayout(db, 'dashboard', { screens: LAPTOP }), [at(1, 0.5), at(2)]);
  assert.deepEqual(readTerminalLayout(db, 'dashboard', { screens: SECOND }), [at(1, 0.5), at(2)], 'the last one');
  assert.deepEqual(readTerminalLayout(db, 'dashboard'), [at(1, 0.5), at(2)]);
  assert.deepEqual(readTerminalLayout(db, 'phone', { screens: DESK }), [], 'nothing of another device');
});

test('a device keeps a bounded number of sets, those used last', () => {
  const db = database();
  saveTerminalLayout(db, 'phone', [at(1)], DESK);
  for (let n = 0; n < MAX_SCREEN_SETS + 3; n++) saveTerminalLayout(db, 'dashboard', [at(1)], `${1000 + n}x900`);
  const kept = db.prepare("SELECT screens FROM terminal_screen_layouts WHERE device = 'dashboard'").all();
  assert.equal(kept.length, MAX_SCREEN_SETS);
  assert.ok(!kept.some((k) => k.screens === '1000x900'));
  assert.ok(kept.some((k) => k.screens === `${1000 + MAX_SCREEN_SETS + 2}x900`));
  assert.deepEqual(readTerminalLayout(db, 'phone', { screens: DESK, exact: true }), [at(1)]);
});

test('a terminal closed on one set of screens leaves the others too; a window of files stays there', () => {
  const db = database();
  saveTerminalLayout(db, 'dashboard', [at(1), at(2, 0.5), tree('home')], DESK);
  saveTerminalLayout(db, 'dashboard', [at(1), at(2), tree('home')], LAPTOP);
  saveTerminalLayout(db, 'dashboard', [at(2)], LAPTOP);
  assert.deepEqual(readTerminalLayout(db, 'dashboard', { screens: DESK }), [at(2, 0.5), tree('home')]);
});

test('what an own window shows changes in every set, its place in none', () => {
  const db = database();
  const small: SavedWindow[] = [{ ...tree('home', 0.5), own: true, state: 'minimized' }];
  saveTerminalLayout(db, 'dashboard', small, LAPTOP);
  saveTerminalLayout(db, 'dashboard', [tree('home'), at(2)], DESK);
  saveTerminalLayout(db, 'dashboard', small, LAPTOP);
  assert.deepEqual(readTerminalLayout(db, 'dashboard', { window: id(2) }), [tree('home'), at(2)], 'the set with it');

  changeSavedWindow(db, 'dashboard', FILES_IDS[0]!, { ...tree('documents', 0.25), state: 'maximized' });
  assert.deepEqual(readTerminalLayout(db, 'dashboard', { screens: DESK }), [tree('documents'), at(2)]);
  const laptop = [{ ...tree('documents', 0.5), own: true, state: 'minimized' }];
  assert.deepEqual(readTerminalLayout(db, 'dashboard', { screens: LAPTOP }), laptop);
  assert.deepEqual(readTerminalLayout(db, 'dashboard'), laptop);

  // Opened again: another terminal, which may have been given a window already.
  saveTerminalLayout(db, 'dashboard', [tree('documents'), at(2), at(3, 0.5)], DESK);
  changeSavedWindow(db, 'dashboard', id(2), at(3, 0.1));
  assert.deepEqual(readTerminalLayout(db, 'dashboard', { screens: DESK }), [tree('documents'), at(3)]);
  changeSavedWindow(db, 'dashboard', FILES_IDS[0]!, null);
  assert.deepEqual(readTerminalLayout(db, 'dashboard', { screens: DESK }), [at(3)]);
  assert.deepEqual(readTerminalLayout(db, 'dashboard', { screens: LAPTOP, exact: true }), []);
});

test('a device that is removed or no longer paired leaves no set behind', () => {
  const db = database();
  for (const device of ['dashboard', 'phone', 'tablet']) saveTerminalLayout(db, device, [at(1)], DESK);
  saveTerminalLayout(db, 'phone', []);
  const devices = () =>
    db
      .prepare('SELECT device FROM terminal_screen_layouts UNION ALL SELECT device FROM terminal_layouts ORDER BY 1')
      .all()
      .map((x) => x.device);
  assert.deepEqual(devices(), ['dashboard', 'dashboard', 'tablet', 'tablet']);
  forgetUnpairedLayouts(db, []);
  assert.deepEqual(devices(), ['dashboard', 'dashboard']);
});

test('only a set of the known form, and one window at a time, is taken from a page', () => {
  assert.deepEqual(readLayoutChange({ windows: [at(1)] }), { windows: [at(1)] });
  assert.deepEqual(readLayoutChange({ windows: [at(1)], screens: DESK }), { windows: [at(1)], screens: DESK });
  assert.deepEqual(readLayoutChange({ window: id(1), as: at(2) }), { window: id(1), as: at(2) });
  assert.deepEqual(readLayoutChange({ window: id(1), as: null }), { window: id(1), as: null });
  for (const odd of [
    {},
    { windows: [at(1)], screens: 'desk' },
    { windows: [at(1)], screens: 5 },
    { windows: [at(1)], other: 1 },
    { windows: [{ ...at(1), own: false }] },
    { window: 'x', as: null },
    { window: id(1) },
    { window: id(1), as: { ...at(1), x: 2 } },
    { window: id(1), as: null, windows: [] },
  ])
    assert.equal(readLayoutChange(odd), undefined, JSON.stringify(odd));
});

test('sets and single windows pass between the real processes', async () => {
  const { runtime, close } = await setup([], { triggers: [] });
  const layouts = terminalCalls(runtime).layouts!;
  try {
    await runtime.saveTerminalLayout('dashboard', [at(1), at(2, 0.5, { own: true })], DESK);
    await runtime.saveTerminalLayout('dashboard', [at(1, 0.5), at(2)], SECOND);
    assert.deepEqual(await runtime.terminalLayout('dashboard', { screens: DESK }), [at(1), at(2, 0.5, { own: true })]);
    await layouts.change!('dashboard', id(1), at(3));
    assert.deepEqual(await runtime.terminalLayout('dashboard', { screens: SECOND, exact: true }), [at(3, 0.5), at(2)]);
    assert.deepEqual(await runtime.terminalLayout('dashboard', { window: id(2) }), [at(3, 0.5), at(2)]);
    await layouts.change!('dashboard', id(2), null);
    assert.deepEqual(await runtime.terminalLayout('dashboard', { screens: DESK }), [at(3)]);
  } finally {
    await close();
  }
  assert.throws(() => validateParams('terminal.layout', { device: 'dashboard', other: 1 }));
});

test('when the screens change, open windows take the places kept for the new set and none opens or closes', () => {
  const mine = [at(1), at(2, 0.5, { state: 'maximized' }), at(3)];
  const kept = [at(1, 0.5, { state: 'maximized', own: true }), at(9)];
  assert.deepEqual(atKeptPlaces(mine, kept), [at(1, 0.5, { state: 'maximized' }), at(2, 0.5), at(3)]);
  assert.deepEqual(atKeptPlaces(mine, [at(1, 0.5)]), [at(1, 0.5), mine[1], at(3)]);
});

test('a window in its own browser window is kept as such until it is brought back', () => {
  const away = new Set([id(1)]);
  const marked = withOwn([at(1), at(2)], away, new Set());
  assert.deepEqual(marked, [at(1, 0, { own: true }), at(2)]);
  assert.equal(withOwn(marked, away, away), marked, 'nothing to change');
  // After a reload nothing is away, and nothing was: it is still one to open there.
  assert.equal(withOwn(marked, new Set(), new Set()), marked);
  assert.deepEqual(withOwn(marked, new Set(), away), [at(1), at(2)]);
});

test('Coding names its set when it saves', async () => {
  const bodies: unknown[] = [];
  const paths: string[] = [];
  const session = {
    request: async (path: string, init?: RequestInit) => {
      paths.push(path);
      if (init?.body) bodies.push(JSON.parse(init.body as string));
      return { windows: [] };
    },
  };
  await saveCoding(session, [at(1)], [], DESK);
  await saveCoding(session, [at(1)], [id(1)], DESK);
  assert.deepEqual(bodies, Array(2).fill({ windows: [at(1)], screens: DESK }));
  assert.deepEqual(paths, ['terminals/layout', `terminals/layout?screens=${DESK}`, 'terminals/layout']);
});
