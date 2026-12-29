import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readWindows } from '../src/terminal-layout.ts';
import {
  DATABASE_ID,
  FILES_IDS,
  fileWindowOf,
  freeCell,
  onScreen,
  placed,
  withAway,
} from '../src/terminal-windows.ts';

const at = (id: string, x: number, y: number, width: number, height: number) => ({
  id,
  folder: 'home',
  x,
  y,
  width,
  height,
});

test('F-174-T03: a new window takes the first free quarter, the whole area when it is alone', () => {
  assert.deepEqual(freeCell([]), { x: 0, y: 0, width: 1, height: 1 });
  assert.equal(freeCell([at('a', 0, 0, 1, 1)]), undefined);
  assert.equal(freeCell([at('a', 0, 0, 0.5, 1), at('b', 0.5, 0, 0.5, 1)]), undefined);
  const three = [at('a', 0, 0, 0.5, 0.5), at('b', 0.5, 0, 0.5, 0.5), at('c', 0, 0.5, 0.5, 0.5)];
  assert.deepEqual(freeCell(three), { x: 0.5, y: 0.5, width: 0.5, height: 0.5 });
  // Shares of the area carry rounding: a hair of overlap is none.
  assert.deepEqual(freeCell([at('a', 0, 0, 0.5000001, 1)]), { x: 0.5, y: 0, width: 0.5, height: 0.5 });
});

test('F-174-T03: places come back to their windows, within the area, and a window keeps its folder', () => {
  const windows = [at('a', 0, 0, 0.5, 1), { ...at('b', 0.5, 0, 0.5, 1), folder: 'relay/fix-1' }];
  assert.deepEqual(
    placed(windows, [
      { id: 'b', x: -1e-17, y: 0, width: 1.0000000000000002, height: 0.5 },
      { id: 'gone', x: 0, y: 0, width: 1, height: 1 },
    ]),
    [at('a', 0, 0, 0.5, 1), { id: 'b', folder: 'relay/fix-1', x: 0, y: 0, width: 1, height: 0.5 }],
  );
});

test('F-174-T65: a window dropped half a pixel past the edge is kept inside, so the base takes it', () => {
  const window = {
    id: '00000000-0000-4000-8000-000000000001',
    folder: 'home',
    x: 0,
    y: 0,
    width: 0.5,
    height: 0.5,
  };
  const [kept] = placed([window], [{ id: window.id, x: 0.5, y: 0.5, width: 0.502, height: 0.502 }]);
  assert.deepEqual(kept, { ...window, x: 0.5, y: 0.5 });
  assert.deepEqual(readWindows([kept]), [kept]);
});

const ID = '0a000000-0000-4000-8000-000000000000';

test('F-174-T31: the base keeps which windows are minimized, the maximized one and the folder of each Files window', () => {
  const files = (i: number) => ({ ...at(FILES_IDS[i]!, 0, 0, 0.5, 1), show: 'files' as const });
  const kept = [
    { ...at(ID, 0, 0, 1, 1), state: 'maximized' as const },
    { ...files(0), folder: 'files', state: 'minimized' as const },
    { ...files(1), folder: 'project:relay', path: 'src/list', state: 'minimized' as const },
    { ...files(2), folder: 'desktop' },
  ];
  assert.deepEqual(readWindows(kept), kept);
  assert.equal(readWindows([{ ...kept[0], state: 'gone' }]), undefined);
  assert.equal(readWindows([{ ...kept[0], state: undefined }]), undefined);
  assert.equal(readWindows([kept[0], { ...kept[3], state: 'maximized' }]), undefined, 'one fills the area');
  const eight = FILES_IDS.map((_, i) => files(i));
  assert.equal(eight.length, 8);
  assert.deepEqual(readWindows(eight), eight);
  assert.equal(readWindows([...eight, { ...files(0), id: ID }]), undefined, 'at most eight Files windows');
});

test('F-174-T31: each Files window has a file window of its own, and the first pair keeps its old ids', () => {
  assert.equal(FILES_IDS[0], '00000000-0000-4000-8000-000000000001');
  assert.equal(fileWindowOf(FILES_IDS[0]!), '00000000-0000-4000-8000-000000000002');
  const all = [...FILES_IDS, ...FILES_IDS.map(fileWindowOf), DATABASE_ID];
  assert.equal(new Set(all).size, 17);
});

test('F-174-T31: a minimized window takes no room from a new one, and keeps its own place', () => {
  const [a, b] = [{ ...at('a', 0, 0, 1, 1), state: 'minimized' as const }, at('b', 0, 0, 0.5, 1)];
  assert.deepEqual(onScreen([a, b]), [b]);
  const moved = { ...b, width: 0.25 };
  const added = at('c', 0.5, 0, 0.5, 1);
  assert.deepEqual(withAway([a, b], [moved, added]), [a, moved, added], 'in the order they had');
});
