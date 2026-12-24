import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readWindows } from '../src/terminal-layout.ts';
import { freeCell, placed } from '../src/terminal-windows.ts';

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
