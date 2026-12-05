import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { lineage, windowSteps, seenWindow } from '../web/src/work-graph-layout.ts';

// F-164 part 3 (design 5b): show done, the window of 10 and its blocks (F-164-T20, T21), collapse/expand all,
// lineage. Invented data.
const node = (id: string, state = 'available', remainingHours: number | null = 2) => ({ id, state, remainingHours });

describe('F-164 views', () => {
  // F-164-T20 and T21 (owner 2026-12-05, option A) replace the fixed "next 10 + one stack": a window of 10 moves
  // through the order, and the steps before and after it fold into one inline block each, with its count and hours.
  it('hides done steps unless shown, shows a window of 10 and folds the steps before and after it', () => {
    const nodes = [node('a', 'done'), ...Array.from({ length: 25 }, (_, i) => node(`s${i}`))];
    const base = { showDone: false, expanded: false, start: 0, openBefore: false, openAfter: false, size: 10 };
    const first = windowSteps(nodes, base);
    assert.deepEqual(
      first.visible.map((n) => n.id),
      Array.from({ length: 10 }, (_, i) => `s${i}`),
    );
    assert.deepEqual([first.before, first.after], [null, { count: 15, hours: 30 }]);
    assert.deepEqual([first.from, first.to, first.total], [1, 10, 25]);
    const second = windowSteps(nodes, { ...base, start: 10 });
    assert.equal(second.visible[0]!.id, 's10');
    assert.deepEqual(
      [second.before, second.after],
      [
        { count: 10, hours: 20 },
        { count: 5, hours: 10 },
      ],
    );
    assert.deepEqual([second.from, second.to], [11, 20]);
    const last = windowSteps(nodes, { ...base, start: 20 });
    assert.deepEqual([last.from, last.to, last.after], [21, 25, null]);
  });

  it('clamps a window past the end, opens one block in place, and Expand all shows every step', () => {
    const nodes = [node('a', 'done'), ...Array.from({ length: 25 }, (_, i) => node(`s${i}`))];
    const base = { showDone: false, expanded: false, start: 10, openBefore: false, openAfter: false, size: 10 };
    assert.deepEqual(
      [windowSteps(nodes, { ...base, start: 90 }).from, windowSteps(nodes, { ...base, start: -5 }).from],
      [21, 1],
    );
    const before = windowSteps(nodes, { ...base, openBefore: true });
    assert.deepEqual([before.visible.length, before.before, before.after], [20, null, { count: 5, hours: 10 }]);
    const after = windowSteps(nodes, { ...base, openAfter: true });
    assert.deepEqual([after.visible.length, after.before, after.after], [15, { count: 10, hours: 20 }, null]);
    const all = windowSteps(nodes, { ...base, expanded: true, showDone: true });
    assert.deepEqual(
      [all.visible.length, all.before, all.after, all.from, all.to, all.total],
      [26, null, null, 1, 26, 26],
    );
    assert.equal(windowSteps(nodes.slice(0, 5), base).after, null);
  });

  it('lineage is every upstream prerequisite and downstream dependent, through every level', () => {
    const nodes = [
      { id: 'a', dependsOn: [] },
      { id: 'b', dependsOn: ['a'] },
      { id: 'c', dependsOn: ['b'] },
      { id: 'd', dependsOn: ['b', 'x'] },
      { id: 'x', dependsOn: [] },
      { id: 'z', dependsOn: [] },
    ];
    assert.deepEqual([...lineage(nodes, 'b')].sort(), ['a', 'b', 'c', 'd']);
    assert.deepEqual([...lineage(nodes, 'd')].sort(), ['a', 'b', 'd', 'x']);
    assert.deepEqual([...lineage(nodes, 'z')], ['z']);
  });
});

describe('F-164 the join: Workshop view settings shared through the HTTP API in SQLite', () => {
  it('starts with done hidden and folded, saves show done and expanded, refuses unknown fields', async () => {
    const store = new Store(':memory:');
    const token = 'v'.repeat(32);
    const server = makeServer(store, token, { language: 'en', timeZone: 'Europe/Rome' });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', () => done()));
    const origin = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`;
    const call = async (method: string, body?: unknown) => {
      const res = await fetch(origin + '/api/live-index/views', {
        method,
        headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      return { status: res.status, data: await res.json() };
    };
    try {
      // F-164-T36 (owner 2026-12-04): a third setting, hideOthers (default false: dim the other areas).
      assert.deepEqual((await call('GET')).data, { showDone: false, expanded: false, hideOthers: false });
      assert.deepEqual((await call('PUT', { showDone: true })).data, {
        showDone: true,
        expanded: false,
        hideOthers: false,
      });
      assert.deepEqual((await call('PUT', { expanded: true })).data, {
        showDone: true,
        expanded: true,
        hideOthers: false,
      });
      assert.deepEqual((await call('PUT', { hideOthers: true })).data, {
        showDone: true,
        expanded: true,
        hideOthers: true,
      });
      assert.deepEqual((await call('GET')).data, { showDone: true, expanded: true, hideOthers: true });
      assert.equal((await call('PUT', { showDone: 'yes' })).status, 400);
      assert.equal((await call('PUT', { hideOthers: 'dim' })).status, 400);
      assert.equal((await call('PUT', { colour: 1 })).status, 400);
    } finally {
      await new Promise<void>((done) => {
        server.close(() => done());
        server.closeAllConnections();
      });
      store.close();
    }
  });
});

it('B-217: seenWindow covers what shows of the stage plus a margin, inside the stage, and keeps a window that still covers it', () => {
  const stage = { left: 0, top: -5000, right: 1000, bottom: 17000 };
  const win = { left: 0, top: 0, right: 1440, bottom: 1000 };
  const size = { width: 1000, height: 22000 };
  const none = { x: 0, y: 0, width: 0, height: 0 };
  const seen = seenWindow(stage, [win], 1, size, none);
  assert.deepEqual(seen, { x: 0, y: 4600, width: 1000, height: 1800 });
  // A short scroll stays inside: the same window, nothing to redraw.
  assert.equal(seenWindow({ ...stage, top: -5200, bottom: 16800 }, [win], 1, size, seen), seen);
  // A long one moves it.
  assert.equal(seenWindow({ ...stage, top: -9000, bottom: 13000 }, [win], 1, size, seen).y, 8600);
  // Zoomed to 2, half as many stage pixels show; a scroll box clips too; the top edge clamps to 0.
  assert.deepEqual(
    seenWindow(
      { left: 0, top: 0, right: 2000, bottom: 44000 },
      [win, { left: 0, top: 100, right: 800, bottom: 600 }],
      2,
      size,
      none,
    ),
    {
      x: 0,
      y: 0,
      width: 800,
      height: 700,
    },
  );
  // A stage scrolled out of sight gets an empty window.
  assert.equal(seenWindow({ left: 0, top: 3000, right: 1000, bottom: 25000 }, [win], 1, size, none).height, 0);
});
