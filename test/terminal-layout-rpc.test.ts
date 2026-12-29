// F-174-T16: every window a page may save also passes the check between the coordinator and the process that keeps it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateParams } from '../src/rpc.ts';
import { MAX_WINDOWS, readWindows } from '../src/terminal-layout.ts';
import type { SavedWindow } from '../src/terminal-view.ts';
import { DATABASE_ID, FILES_IDS, fileWindowOf } from '../src/terminal-windows.ts';
import { setup } from './fixtures/watch-runtime.ts';

const place = { x: 0, y: 0, width: 0.5, height: 0.5 };
const id = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

// Every field a window can have, by its name: without a new one here the types do not check.
const WITH: { [K in keyof Required<SavedWindow>]: SavedWindow & Required<Pick<SavedWindow, K>> } = (() => {
  const shell = { id: id(1), folder: 'home', ...place };
  const file = { id: fileWindowOf(FILES_IDS[0]!), folder: 'home', show: 'file' as const, path: 'src/a.ts', ...place };
  return {
    id: shell,
    folder: shell,
    agent: { ...shell, agent: 'codex' },
    conversation: { ...shell, agent: 'claude', conversation: id(2) },
    host: { ...shell, host: 'A host' },
    within: { ...shell, within: 'Desktop/parts' },
    show: file,
    path: file,
    state: { ...shell, state: 'minimized' },
    own: { ...shell, own: true },
    x: shell,
    y: shell,
    width: shell,
    height: shell,
  };
})();

test('each field of a window that the page may save also passes the limits of terminal.saveLayout', () => {
  for (const [field, window] of Object.entries(WITH)) {
    assert.ok(field in window, field);
    assert.ok(readWindows([window]), `the page may send ${field}`);
    assert.doesNotThrow(() => validateParams('terminal.saveLayout', { device: 'dashboard', windows: [window] }), field);
  }
});

test('a layout with every kind of window is kept through the real processes', async () => {
  const { runtime, close } = await setup([], { triggers: [] });
  try {
    const windows: SavedWindow[] = [
      { id: id(1), folder: 'home', agent: 'claude', conversation: id(3), state: 'maximized', ...place },
      { id: id(2), folder: 'home', host: 'A host', state: 'minimized', ...place },
      { id: FILES_IDS[0]!, folder: 'relay/lane', show: 'files', path: 'src', ...place },
      { id: fileWindowOf(FILES_IDS[0]!), folder: 'relay/lane', show: 'file', path: 'src/a.ts', ...place },
      { id: id(4), folder: 'home', within: 'Desktop/parts', ...place },
      { id: DATABASE_ID, folder: 'database', show: 'database', ...place },
    ];
    while (windows.length < MAX_WINDOWS) windows.push({ id: id(windows.length + 10), folder: 'home', ...place });
    assert.ok(readWindows(windows), 'the page may send it');
    await runtime.saveTerminalLayout('dashboard', windows);
    assert.deepEqual(await runtime.terminalLayout('dashboard'), windows);
    // F-174-T86: a database of any place, one the search found or one of a path pasted.
    for (const [folder, path] of [
      ['nerv', 'nerv.sqlite'],
      ['project:relay/job-1a2b', 'data/parts.db'],
      ['home', 'Documents/club.db'],
    ] as const) {
      const one: SavedWindow[] = [{ id: DATABASE_ID, folder, show: 'database', path, ...place }];
      assert.ok(readWindows(one), 'the page may send it');
      await runtime.saveTerminalLayout('dashboard', one);
      assert.deepEqual(await runtime.terminalLayout('dashboard'), one);
    }
  } finally {
    await close();
  }
});
