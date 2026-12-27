import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readWindows } from '../src/terminal-layout.ts';
import {
  DATABASE_ID,
  FILES_IDS,
  TREE_PLACE,
  besideTree,
  fileWindowOf,
  freeCell,
  onScreen,
  placeBesideTree,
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

test('F-174-T13: the tree opens as a third, and what is there keeps its arrangement', () => {
  const [a, b] = besideTree([at('a', 0, 0, 0.25, 1), at('b', 0.25, 0, 0.75, 1)]);
  const round = (n: number) => Math.round(n * 1000) / 1000;
  assert.deepEqual([a!.x, a!.width, b!.x, b!.width].map(round), [0.333, 0.167, 0.5, 0.5]);
  assert.ok(readWindows([{ ...at(ID, 0, 0, 0, 0), ...b, id: ID }]), 'the base takes such a place');
});

const ID = '0a000000-0000-4000-8000-000000000000';
test('F-174-T13: a window opens beside the tree, which stays where the owner put it', () => {
  const tree = { ...at('tree', 0, 0, 0, 0), ...TREE_PLACE };
  assert.deepEqual(placeBesideTree([tree], 'tree')!.place, { x: 1 / 3, y: 0, width: 1 - 1 / 3, height: 1 });
  for (const [dragged, place] of [
    [at('tree', 0, 0, 0.25, 1), { x: 0.25, y: 0, width: 0.75, height: 1 }],
    [at('tree', 0.75, 0, 0.25, 0.5), { x: 0, y: 0, width: 0.75, height: 1 }],
  ] as const)
    assert.deepEqual(placeBesideTree([dragged], 'tree'), { windows: [dragged], place });
  const whole = placeBesideTree([at('tree', 0, 0, 1, 1)], 'tree')!;
  assert.deepEqual(whole.windows, [tree], 'one that fills the area makes room');
  // The largest other one gives half: below itself, or beside when it is wide.
  const file = { ...at('file', 0, 0, 0, 0), x: 0.25, width: 0.5 };
  const dragged = at('tree', 0, 0, 0.25, 1);
  const third = placeBesideTree([dragged, { ...file, height: 1 }, at('b', 0.75, 0, 0.25, 1)], 'tree')!;
  assert.deepEqual(third.place, { x: 0.25, y: 0.5, width: 0.5, height: 0.5 });
  assert.deepEqual(third.windows[0], dragged);
  assert.deepEqual(third.windows[1], { ...file, height: 0.5 });
  assert.deepEqual(placeBesideTree([dragged, at('w', 0.25, 0, 0.75, 0.5)], 'tree')!.place, {
    x: 0.625,
    y: 0,
    width: 0.375,
    height: 0.5,
  });
  assert.equal(placeBesideTree([dragged, at('s', 0.25, 0, 0.3, 0.3)], 'tree'), undefined, 'too small to share');
});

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
