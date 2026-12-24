// @ts-check
// B-343-T01 (owner 2026-12-12, two River screenshots: lines over the batch cards, the pool's chips and the side
// column's titles, in bundles at the batch rows; the owner's rule of 2026-12-11: lines run in the gaps between cards,
// never over text, no two on one path): at 1440 px, with two queues of four batches, the pool below and the plan column
// open, no line of NERV's river crosses a batch card, a pool chip or the side column, every line stays inside the river
// and no two lines share a run. 🧱 Bricks routes them (bricks:B-049-T01, 0.28.0). Italian and English. In Chrome (run
// `npm run build` first). Neutral invented data. Since 🧱 Bricks 0.30.0 (owner 2026-12-13, "ok, go side rails then"):
// each dependency line leaves and enters its row from the side and crosses no text, and the rule holds right after
// All steps is switched off and on live (B-343-T02).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { databasePath } from '../src/config.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { browser } from './fixtures/browser.mjs';
import { stackAll } from './fixtures/river-mock.mjs';

const id = (n) => `F-001-T${String(n).padStart(2, '0')}`;
const step = (n, over = {}) => ({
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
  agentHours: 1,
  remainingHours: 1,
  dependsOn: [],
  placement: n,
  source: { file: `docs/work/tasks/${id(n)}.json`, url: null },
  ...over,
});
const waits = (n, on) => step(n, { state: 'locked', agentReady: false, dependsOn: on.map((m) => `alpha:${id(m)}`) });
const owner = (n, on = []) =>
  step(n, {
    title: `Invented owner check ${n}`,
    ownerKind: 'check',
    ownerHours: 0.25,
    agentHours: 0,
    remainingHours: 0.25,
    ...(on.length ? { state: 'locked', agentReady: false, dependsOn: on.map((m) => `alpha:${id(m)}`) } : {}),
  });

/** Axis-aligned runs of an SVG path made of M and L commands, in page coordinates. */
const runs = (d, dx, dy) => {
  const p = [...d.matchAll(/-?\d+(?:\.\d+)?/g)].map((m) => Number(m[0]));
  const points = [];
  for (let i = 0; i + 1 < p.length; i += 2) points.push([p[i] + dx, p[i + 1] + dy]);
  return points.slice(1).map((b, i) => [points[i], b]);
};
/** True when a run passes through a box's inside (a run along its edge or ending on it does not). */
const over = ([[x1, y1], [x2, y2]], b, e = 0.5) =>
  Math.max(x1, x2) > b.left + e &&
  Math.min(x1, x2) < b.right - e &&
  Math.max(y1, y2) > b.top + e &&
  Math.min(y1, y2) < b.bottom - e;
/** True when two runs lie on one path: parallel, closer than 1.5 px, overlapping by more than a pixel. */
const shared = ([[ax1, ay1], [ax2, ay2]], [[bx1, by1], [bx2, by2]]) => {
  const overlap = (a1, a2, b1, b2) =>
    Math.min(Math.max(a1, a2), Math.max(b1, b2)) - Math.max(Math.min(a1, a2), Math.min(b1, b2));
  if (ax1 === ax2 && bx1 === bx2) return Math.abs(ax1 - bx1) < 1.5 && overlap(ay1, ay2, by1, by2) > 1;
  if (ay1 === ay2 && by1 === by2) return Math.abs(ay1 - by1) < 1.5 && overlap(ax1, ax2, bx1, bx2) > 1;
  return false;
};

/** The words and the pool's time axis no line crosses (as 🧱 Bricks' own geometry check reads them). */
const TEXTS =
  '.bx-rv-zone-label, .bx-rv-dayline, .bx-rv-pool-label, .bx-rv-milestone, .bx-rv-start, .bx-rv-lane, .bx-rv-now > span';
/** A card's row: the cards level with it on one line at most 8 px apart (a line of pool chips), as 🧱 Bricks reads it. */
const row = (cards, card) => {
  let r = card;
  for (let grown = true; grown;) {
    grown = false;
    for (const c of cards) {
      const level = c.top < r.bottom && r.top < c.bottom;
      const near = Math.max(c.left, r.left) - Math.min(c.right, r.right) <= 8;
      if (level && near && (c.left < r.left || c.right > r.right)) {
        r = { ...r, left: Math.min(r.left, c.left), right: Math.max(r.right, c.right) };
        grown = true;
      }
    }
  }
  return r;
};
/** The problems with a line's end run (from the row outward): at the row's left or right edge, inside its height, sideways. */
const fromSide = ([[x, y], [nx, ny]], r, name) => {
  const left = Math.abs(x - r.left) < 1;
  const right = Math.abs(x - r.right) < 1;
  return [
    ...(left || right ? [] : [`${name} away from its row's edges at ${x}`]),
    ...(y > r.top && y < r.bottom ? [] : [`${name} outside its row's height at ${y}`]),
    ...(Math.abs(ny - y) < 0.5 && (left ? nx < x : nx > x) ? [] : [`${name} not from the side`]),
  ];
};

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(
    `the river's lines run in the gutters, never over cards, chips or the side column (${language})`,
    { timeout: 180000 },
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'nerv-river-lines-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-river-lines-home-'));
      cpSync(resolve('dist/web/browser'), root, { recursive: true });
      const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
        version: 1,
        nodes: [
          // 80 hours of agent work: two queues of four batches; later batches wait on earlier ones across the queues.
          ...Array.from({ length: 80 }, (_, i) => {
            const n = i + 1;
            const on = { 25: [3], 33: [12, 14], 47: [5], 52: [21], 61: [44], 68: [27], 74: [58, 60] }[n];
            return on ? waits(n, on) : step(n);
          }),
          // The pool below: owner checks after batch steps, and agent steps after the checks.
          owner(81, [9]),
          owner(82, [36]),
          owner(83),
          waits(84, [81]),
          waits(85, [82, 83]),
          waits(86, [70]),
        ],
        edges: [],
        repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
      });
      const store = new Store(databasePath(home), undefined, { home });
      store.forecastSettings().save({ queues: 2, hoursPerDay: 4 });
      Object.assign(store, {
        liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
      });
      const token = 'l'.repeat(32);
      const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      const q = (sel) => `document.querySelector(${JSON.stringify(sel)})`;
      try {
        await browser(async ({ page, evaluate, until, errors }) => {
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
          await until(`!!${q('[data-testid="wg-view-river"] button')}`, 30000);
          await evaluate(`${q('[data-testid="wg-view-river"] button')}.click()`);
          // F-238-T08: every line is drawn with the switch on.
          await until(`!!${q('[data-testid="wg-lines-deps"] button')}`, 15000);
          await evaluate(`document.querySelector('[data-testid="wg-lines-deps"] button').click()`);
          await until(
            `!!${q('[data-testid="wg-river"] bx-river .bx-wg-line')} && !!${q('[data-testid="rv-plan"] nerv-plan-column')}`,
            15000,
          );
          // The lines are routed after the layout settles: wait until two reads a frame apart agree.
          const read = `(() => {
            const rv = ${q('[data-testid="wg-river"] bx-river .bx-rv')};
            const box = (e) => { const r = e.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }; };
            return JSON.stringify({
              river: box(rv),
              cards: [...rv.querySelectorAll('[data-batch-id], [data-pool-step]')].map((c) => ({ id: c.getAttribute('data-batch-id') ?? c.getAttribute('data-pool-step'), ...box(c) })),
              side: box(${q('[data-testid="rv-plan"]')}),
              texts: [...rv.querySelectorAll(${JSON.stringify(TEXTS)})].flatMap((t) => {
                const range = document.createRange();
                range.selectNodeContents(t);
                const r = range.getBoundingClientRect();
                return r.width ? [{ id: t.className + ' ' + t.textContent.trim().slice(0, 30), left: r.left, top: r.top, right: r.right, bottom: r.bottom }] : [];
              }),
              lines: [...rv.querySelectorAll('.bx-wg-line')].map((g) => {
                const s = g.ownerSVGElement.getBoundingClientRect();
                return { id: g.dataset.line, kind: g.dataset.edgeKind, d: g.querySelector('.bx-wg-edge').getAttribute('d'), dx: s.left, dy: s.top };
              }),
            });
          })()`;
          const rule = async (/** @type {string} */ look) => {
            let seen = '';
            for (let i = 0; i < 40; i++) {
              const now = await evaluate(
                `new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(${read}))))`,
              );
              if (now === seen) break;
              seen = now;
            }
            const { river, cards, side, texts, lines } = JSON.parse(seen);
            const batches = cards.filter((c) => /^q\d-b\d+$/.test(c.id));
            assert.ok(
              ['q1', 'q2'].every((k) => batches.filter((c) => c.id.startsWith(k + '-')).length >= 4),
              `two queues of four batches: ${batches.map((c) => c.id)}`,
            );
            assert.ok(cards.length > batches.length, 'the pool has chips');
            // Changed with F-238-T11 (was: at least 8 lines): a line for each batch to the next of its queue, and none for
            // a dependency that order implies, nor for a pool step whose card is not looked at (🧱 Bricks B-106-T01).
            assert.equal(
              lines.filter((l) => l.kind === 'queue').length,
              batches.length - 2,
              `each batch follows the one before it: ${lines.map((l) => l.id)}`,
            );
            const problems = [];
            const all = lines.map((l) => ({ id: l.id, runs: runs(l.d, l.dx, l.dy) }));
            for (const l of all) {
              for (const run of l.runs) {
                for (const [x, y] of run) {
                  if (x < river.left - 0.5 || x > river.right + 0.5 || y < river.top - 0.5 || y > river.bottom + 0.5)
                    problems.push(`${l.id} leaves the river at ${x},${y}`);
                }
                if (over(run, side)) problems.push(`${l.id} crosses the side column`);
                for (const c of cards) if (over(run, c)) problems.push(`${l.id} crosses ${c.id}`);
                for (const t of texts) if (over(run, t, 1)) problems.push(`${l.id} crosses the text ${t.id}`);
              }
            }
            // Side rails (owner 2026-12-13, "ok, go side rails then"): a dependency line leaves its card's row at the
            // left or right edge and enters the target's row from the side (a folded group's head is not a card).
            const box = new Map(cards.map((c) => [c.id, c]));
            const deps = lines.filter((x) => x.kind !== 'queue');
            assert.ok(
              deps.some((l) => l.id.split('->').every((end) => box.has(end))),
              `a dependency line between two cards: ${deps.map((l) => l.id)}`,
            );
            for (const l of deps) {
              const [from, to] = l.id.split('->');
              const [first, ...rest] = all.find((a) => a.id === l.id).runs;
              const last = rest.at(-1) ?? first;
              if (box.has(from)) problems.push(...fromSide(first, row(cards, box.get(from)), `${l.id} leaves`));
              if (box.has(to))
                problems.push(...fromSide([last[1], last[0]], row(cards, box.get(to)), `${l.id} enters`));
            }
            for (const [i, a] of all.entries()) {
              for (const b of all.slice(i + 1)) {
                if (a.runs.some((r) => b.runs.some((s) => shared(r, s))))
                  problems.push(`${a.id} and ${b.id} share a path`);
              }
            }
            assert.deepEqual(
              [...new Set(problems)],
              [],
              `the owner rule, ${look}: lines in the gutters, apart, inside the river`,
            );
          };
          await until(
            `[...document.querySelectorAll('[data-testid="wg-river"] bx-river .bx-wg-line')].some((g) => g.dataset.edgeKind === 'needs')`,
            15000,
          );
          await stackAll({ evaluate, until });
          await rule('step cards in the bands');
          // B-343-T02 (🧱 Bricks:B-052-T01, 0.30.0): the lines follow a live switch of All steps, no reload: folded to
          // their batch cards (the look where the pool sits highest), then the step cards again; no stale paths.
          const all = q('[data-testid="rv-stack-all"]');
          const pressed = `(${all}.getAttribute('aria-checked') ?? ${all}.getAttribute('aria-pressed'))`;
          await evaluate(`${all}.click()`);
          await until(`${pressed} === 'false'`, 5000);
          await rule('batch cards, All steps switched off live');
          await evaluate(`${all}.click()`);
          await until(`${pressed} === 'true'`, 5000);
          await rule('step cards, All steps switched on live');
          assert.deepEqual(errors, [], 'no page errors');
        });
      } finally {
        await new Promise((done) => {
          server.close(() => done(undefined));
          server.closeAllConnections();
        });
        store.close();
        rmSync(root, { recursive: true, force: true });
        rmSync(home, { recursive: true, force: true });
      }
    },
  );
}
