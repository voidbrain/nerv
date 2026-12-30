// @ts-check
// F-160-T02 & F-160-T04: the Workshop work graph view end to end in Chrome (run `npm run build` first): fake
// coordinator index (streamable HTTP MCP) -> real tools process -> GET /api/live-index/graph -> built LiveIndexCard
// on /full. Covers the queue-order layout (F-164), repo/area/goal filters, node detail panel & source link, Eva skill-tree skin
// (done / available / locked / blocked) in Eva dark & light, Simple unchanged, offline state, phone width (320 px),
// reduced motion, and axe. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { fingerprint } from '../src/mcp.ts';
import { ProcessClient } from '../src/process-client.ts';
import { readLiveIndex, readLiveIndexAreas, readLiveIndexGraph, readLiveIndexRecord } from '../src/runtime-tools.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun, textContrast } from './fixtures/axe.mjs';
import { makeBigGraph, BIG_NODE_COUNT } from './fixtures/big-work-graph.ts';

const AXE = axeRun('nerv-live-index-card');
// F-149-T01: axe cannot decide text drawn in a chart's SVG; textContrast measures it against the chart background.
const CHART_SVG = 'measured by textContrast against the chart background';
const CHARTS_AXE = axeRun('nerv-live-index-card', {
  'bx-donut-chart svg': CHART_SVG,
  'bx-stacked-bar-chart svg': CHART_SVG,
  'bx-sunburst-chart svg': CHART_SVG,
});
const NO_FINDINGS = { violations: [], undecided: [] };
const SELECT = { lang: 0, theme: 1, mode: 2 };
const READ_ONLY = { readOnlyHint: true, destructiveHint: false };
const STR = { type: 'string' };
const TOOLS = [
  { name: 'waiting_on_me', description: "The owner's turn.", inputSchema: { type: 'object' }, annotations: READ_ONLY },
  {
    name: 'blocked_by',
    description: 'Blocked items.',
    inputSchema: { type: 'object', properties: { ref: STR } },
    annotations: READ_ONLY,
  },
  {
    name: 'solution_areas',
    description: 'Areas across repositories in the solution area order.',
    inputSchema: { type: 'object', properties: {} },
    annotations: READ_ONLY,
  },
  {
    name: 'work_graph',
    description: 'Dependency graph of open work across repositories.',
    inputSchema: { type: 'object', properties: { repo: STR, lane: STR, area: STR, target: STR } },
    annotations: READ_ONLY,
  },
  {
    name: 'record_document',
    description: "One record's Markdown or one step's JSON by repo:ID.",
    inputSchema: { type: 'object', properties: { ref: STR }, required: ['ref'] },
    annotations: READ_ONLY,
  },
];
const SNAPSHOT = new Date(Date.now() - 5 * 60_000).toISOString();
const src = (repo, file) => ({
  repo,
  file,
  commit: 'abc1234',
  url: `https://github.com/example/${repo}/blob/abc1234/${file}`,
});
const GRAPH = {
  version: 1,
  snapshot: SNAPSHOT,
  unknown: [{ repo: 'gamma', message: 'HTTP 404' }],
  nodes: [
    {
      id: 'alpha:F-001-T01',
      repo: 'alpha',
      stepId: 'F-001-T01',
      parent: 'F-001',
      kind: 'step',
      title: 'Finished foundation',
      lane: 'agent',
      runner: 'agent',
      area: 'api',
      areas: ['api'],
      ownerKind: null,
      remainingHours: 0,
      agentHours: 0,
      ownerHours: null,
      estimate: 1,
      estimateMissing: false,
      actualHours: 1.5,
      status: 'closed',
      state: 'done',
      source: src('alpha', 'docs/work/tasks/F-001-T01.json'),
      slack: null,
      onCriticalPath: false,
      dependsOn: [],
      unlocks: ['alpha:F-001-T02'],
      mustFollow: [],
      mustPrecede: ['alpha:F-001-T02', 'beta:F-002-T01'],
    },
    {
      id: 'alpha:F-001-T02',
      repo: 'alpha',
      stepId: 'F-001-T02',
      parent: 'F-001',
      kind: 'step',
      title: 'Build endpoint',
      lane: 'agent',
      runner: 'agent',
      area: 'api',
      areas: ['api', 'work-graph'],
      ownerKind: null,
      remainingHours: 2,
      agentHours: 2,
      ownerHours: null,
      estimate: 2,
      estimateMissing: false,
      actualHours: null,
      status: 'planned',
      state: 'available',
      source: src('alpha', 'docs/work/tasks/F-001-T02.json'),
      slack: 0,
      onCriticalPath: true,
      dependsOn: ['alpha:F-001-T01'],
      unlocks: ['beta:F-002-T01'],
      mustFollow: ['alpha:F-001-T01'],
      mustPrecede: ['beta:F-002-T01'],
    },
    {
      id: 'beta:F-002-T01',
      repo: 'beta',
      stepId: 'F-002-T01',
      parent: 'F-002',
      kind: 'step',
      title: 'Owner sign-off',
      lane: 'owner',
      runner: 'owner',
      areas: ['ui'],
      ownerKind: 'procedure',
      remainingHours: 0.5,
      agentHours: 0,
      ownerHours: 0.5,
      estimate: 0.5,
      estimateMissing: false,
      actualHours: null,
      status: 'planned',
      state: 'locked',
      source: src('beta', 'docs/work/tasks/F-002-T01.json'),
      slack: 0,
      onCriticalPath: true,
      dependsOn: ['alpha:F-001-T02'],
      unlocks: [],
      mustFollow: ['alpha:F-001-T01', 'alpha:F-001-T02'],
      mustPrecede: [],
    },
    {
      id: 'beta:F-003-T01',
      repo: 'beta',
      // F-164-T25: pinned in the Now lane (coordinator:F-035-T06), home area ui.
      area: 'ui',
      pinned: true,
      placement: 1,
      stepId: 'F-003-T01',
      parent: 'F-003',
      kind: 'step',
      title: 'Waiting on unreadable gamma',
      lane: 'night',
      runner: 'night',
      areas: ['ui'],
      ownerKind: null,
      remainingHours: 1,
      agentHours: 1,
      ownerHours: null,
      estimate: 1,
      estimateMissing: false,
      actualHours: null,
      status: 'planned',
      state: 'blocked',
      source: src('beta', 'docs/work/tasks/F-003-T01.json'),
      slack: 1.5,
      onCriticalPath: false,
      dependsOn: [],
      unlocks: [],
      mustFollow: [],
      mustPrecede: [],
    },
  ],
  edges: [
    { from: 'alpha:F-001-T01', to: 'alpha:F-001-T02', crossRepo: false },
    { from: 'alpha:F-001-T02', to: 'beta:F-002-T01', crossRepo: true },
  ],
  criticalPath: ['alpha:F-001-T02', 'beta:F-002-T01'],
  totalHours: 2.5,
  partial: true,
  gaps: { recordsWithoutSteps: [], missingEstimate: [], danglingPrerequisites: [], brokenChains: [] },
  problems: [{ kind: 'unreadable-repository', repo: 'gamma', message: 'gamma: HTTP 404' }],
  facets: { repos: ['alpha', 'beta'], lanes: ['agent', 'night', 'owner'], areas: ['api', 'ui', 'work-graph'] },
  // B-212: the names the coordinator serves (coordinator:F-033-T11); charts and cards show them, not the IDs.
  repos: [
    { id: 'alpha', emoji: '🧪', label: 'Alpha Works' },
    { id: 'beta', emoji: null, label: 'Beta' },
  ],
  goal: null,
};

function fakeIndex() {
  const s = createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => (raw += d));
    req.on('end', () => {
      const m = JSON.parse(raw);
      if (m.id === undefined) return res.writeHead(202).end();
      const json = (result) =>
        res.setHeader('content-type', 'application/json').end(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }));
      if (m.method === 'initialize') return json({ protocolVersion: '2025-06-18', capabilities: { tools: {} } });
      if (m.method === 'tools/list') return json({ tools: TOOLS });
      const name = m.params.name;
      const args = m.params.arguments ?? {};
      let a;
      if (name === 'record_document') {
        // F-164-T14: the record comes from the index, also for a repository with no checkout on this Mac.
        const text =
          args.ref === 'alpha:F-001'
            ? '# Sample record\n\n- first point\n\n<b>raw</b> see [the plan](../../plan.md)\n'
            : `# Record ${args.ref}\n`;
        a = {
          version: 1,
          snapshot: SNAPSHOT,
          unknown: [],
          ref: args.ref,
          document: {
            kind: 'record',
            format: 'markdown',
            text,
            truncated: args.ref === 'alpha:F-001',
            source: src('alpha', 'docs/work/records/F-001.md'),
          },
        };
      } else if (name === 'solution_areas') {
        a = {
          version: 1,
          snapshot: SNAPSHOT,
          unknown: [],
          items: [
            { rank: 1, ref: 'alpha:api', known: true, title: 'Invented API', done: 1, open: 1, hoursLeft: 2 },
            { rank: 2, ref: 'beta:ui', known: true, title: 'Invented UI', done: 0, open: 2, hoursLeft: 3.5 },
          ],
          unordered: [],
          problems: ['alpha: invented area problem'],
        };
      } else if (name === 'work_graph') {
        let nodes = GRAPH.nodes;
        if (args.repo) nodes = nodes.filter((n) => n.repo === args.repo);
        if (args.area) nodes = nodes.filter((n) => n.areas.includes(args.area));
        // B-191: like the live index, a target narrows the graph to the goal and its prerequisite chain.
        if (args.target) {
          const chain = new Set([args.target]);
          for (let grew = true; grew;) {
            grew = false;
            for (const e of GRAPH.edges)
              if (chain.has(e.to) && !chain.has(e.from)) {
                chain.add(e.from);
                grew = true;
              }
          }
          nodes = nodes.filter((n) => chain.has(n.id));
        }
        const kept = new Set(nodes.map((n) => n.id));
        const goal = args.target
          ? {
              target: args.target,
              title: 'Owner sign-off',
              openSteps: ['alpha:F-001-T02', 'beta:F-002-T01'],
              agentHours: 2,
              ownerHours: 0.5,
              criticalPathHours: 2.5,
              criticalPath: ['alpha:F-001-T02', 'beta:F-002-T01'],
              partial: false,
            }
          : null;
        a = { ...GRAPH, nodes, edges: GRAPH.edges.filter((e) => kept.has(e.from) && kept.has(e.to)), goal };
      } else {
        a = { version: 1, snapshot: SNAPSHOT, unknown: [], steps: [], items: [] };
      }
      json({ content: [{ type: 'text', text: JSON.stringify(a) }], structuredContent: a });
    });
  });
  return new Promise((done) => s.listen(0, '127.0.0.1', () => done(s)));
}

async function choose(evaluate, index, value) {
  await evaluate(
    `(() => { const s = document.querySelectorAll('nerv-dashboard select')[${index}]; s.value = '${value}'; s.dispatchEvent(new Event('change')); })()`,
  );
  await new Promise((done) => setTimeout(done, 120));
}

test(
  'F-160: Workshop work graph renders swimlanes, node detail, filters, Eva skill-tree skin, phone text fallback, offline state and passes axe',
  { timeout: 180000 },
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-wg-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-wg-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    // F-164: a configured checkout of alpha for the documents a record links to; F-164-T14: the record itself comes
    // from the index's record_document (no record file in the checkout).
    const alpha = join(home, 'alpha');
    mkdirSync(join(alpha, 'docs'), { recursive: true });
    writeFileSync(join(alpha, 'docs/plan.md'), '# The plan\n');
    const index = /** @type {import('node:http').Server} */ (await fakeIndex());
    const url = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (index.address()).port}/mcp`;
    writeFileSync(
      join(home, 'config.json'),
      JSON.stringify({
        codingRepos: [{ id: 'alpha', localPath: alpha, defaultBranch: 'main' }],
        tools: {
          mcp: [{ id: 'coordinator', url }],
          grants: TOOLS.map((t) => ({
            server: 'coordinator',
            tool: t.name,
            effect: 'read',
            eva: '00',
            fingerprint: fingerprint(t),
          })),
        },
      }),
    );
    const tools = new ProcessClient(new URL('../src/tools-process.ts', import.meta.url), [home], 'tools', 30_000);
    const store = Object.assign(new Store(':memory:', undefined, { home }), {
      // F-167-T01: the header's language select saves NERV's language; this service keeps it in memory.
      setLanguage: async (language) => ({ language }),
      liveIndex: () => readLiveIndex({ home, toolsProcess: () => tools }),
      liveIndexGraph: (q) => readLiveIndexGraph({ home, toolsProcess: () => tools }, q),
      liveIndexRecord: (ref) => readLiveIndexRecord({ home, toolsProcess: () => tools }, ref),
      liveIndexAreas: () => readLiveIndexAreas({ home, toolsProcess: () => tools }),
    });
    const token = 't'.repeat(32);
    const api = makeServer(store, token, { webRoot: root, language: 'en', timeZone: 'Europe/Rome' });
    await new Promise((done) => api.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (api.address()).port}`;
    const closeIndex = () =>
      new Promise((done) => {
        index.close(() => done(undefined));
        index.closeAllConnections();
      });

    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        // B-258: the first views read is sent at once but answered only after the Show done click, as on a slow CI runner.
        await page('Page.addScriptToEvaluateOnNewDocument', {
          source: `(() => {
            const real = window.fetch;
            let release, held = false;
            const gate = new Promise((r) => (release = r));
            window.__releaseViews = release;
            window.fetch = (input, init) => {
              if (!held && String(input).endsWith('/api/live-index/views') && (init?.method ?? 'GET') === 'GET') {
                held = true;
                const answer = real(input, init);
                return gate.then(() => answer).then((r) => ((window.__viewsRead = true), r));
              }
              return real(input, init);
            };
          })()`,
        });
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        await until(`!!document.querySelector('[data-testid="li-tab-graph"]')`, 30000);
        await choose(evaluate, SELECT.theme, 'simple');

        // Switch to Workshop tab.
        await evaluate(`document.querySelector('[data-testid="li-tab-graph"]').click()`);
        // F-164: done steps are hidden by default; Show done (kept server-side, shared between devices) shows them.
        await until(`document.querySelectorAll('nerv-work-graph .wg-node').length === 3`, 30000);
        assert.equal(
          await evaluate(`document.querySelector('[data-testid="wg-show-done"] button').getAttribute('aria-checked')`),
          'false',
        );
        await evaluate(`document.querySelector('[data-testid="wg-show-done"] button').click()`);
        await until(`document.querySelectorAll('nerv-work-graph .wg-node').length === 4`, 30000);
        // B-258: the read asked before the click answers now; it never undoes the click.
        assert.equal(
          await evaluate('typeof window.__releaseViews + " " + window.__viewsRead'),
          'function undefined',
          'the read is held',
        );
        await evaluate('window.__releaseViews()');
        await until('window.__viewsRead === true', 30000);
        await evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))');
        assert.equal(
          await evaluate(`document.querySelectorAll('nerv-work-graph .wg-node').length`),
          4,
          'done still shown',
        );
        // The switch changes the view at once; the service stores it when the PUT lands.
        for (let i = 0; i < 100 && !store.workshopViews().get().showDone; i++)
          await new Promise((r) => setTimeout(r, 50));
        assert.deepEqual(store.workshopViews().get(), { showDone: true, expanded: false });
        // B-216: with nothing hovered, focused or selected, a critical-path card has the plain frame: the accent frame
        // means focus or selection only; "critical" is said in words and by the thicker line.
        const frames = await evaluate(
          `(() => { const plain = ':not(.lineage):not(.selected):not(.dim):not(.waits):not(.needs)'; const f = (n) => n && getComputedStyle(n).borderTopColor + ' ' + getComputedStyle(n).boxShadow; return [f(document.querySelector('nerv-work-graph .wg-node.critical' + plain)), f(document.querySelector('nerv-work-graph .wg-node:not(.critical)' + plain))]; })()`,
        );
        assert.ok(frames[0] && frames[1], JSON.stringify(frames));
        assert.equal(frames[0], frames[1], 'a critical card looks like any card until it is focused');
        // B-218: a one-line and a two-line title leave the top line at the top and the meta line at the bottom of every card.
        const firstTitle = `document.querySelector('nerv-work-graph .wg-node-box .wg-node-title')`;
        const shortTitle = await evaluate(`${firstTitle}.textContent`);
        await evaluate(
          `${firstTitle}.textContent = 'A title long enough to wrap onto a second line of the card, as real step titles do'`,
        );
        const rows = await evaluate(
          `JSON.stringify([...document.querySelectorAll('nerv-work-graph .wg-node-box')].map((c) => { const top = c.querySelector('.wg-node-top'), title = c.querySelector('.wg-node-title'), meta = c.querySelector('.wg-node-meta'); return [Math.round(title.getBoundingClientRect().height), Math.round(top.getBoundingClientRect().top - c.getBoundingClientRect().top), Math.round(c.getBoundingClientRect().bottom - meta.getBoundingClientRect().bottom)]; }))`,
        ).then(JSON.parse);
        assert.ok(
          new Set(rows.map((r) => r[0])).size > 1,
          'the fixture has one- and two-line titles: ' + JSON.stringify(rows),
        );
        assert.equal(new Set(rows.map((r) => r[1])).size, 1, 'top line: ' + JSON.stringify(rows));
        assert.equal(new Set(rows.map((r) => r[2])).size, 1, 'meta line: ' + JSON.stringify(rows));
        // B-220: an emoji project mark (taller in the macOS emoji font) never makes one card's top line taller than another's.
        const tops = await evaluate(
          `JSON.stringify([...document.querySelectorAll('nerv-work-graph .wg-node-box .wg-node-top')].map((t) => [t.querySelector('.wg-repo').textContent, t.getBoundingClientRect().height]))`,
        ).then(JSON.parse);
        assert.equal(new Set(tops.map((r) => r[1])).size, 1, 'top line height: ' + JSON.stringify(tops));
        await evaluate(`${firstTitle}.textContent = ${JSON.stringify(shortTitle)}`);
        // F-164-T28, F-164-T53: the situation tree. B-221: since F-164-T53 ("Pack rows", owner) cards fill each row in
        // the queue order instead of rows by dependency depth, so the pinned Now step reads first and the row has no
        // holes; dependency and flow lines each with a switch and a legend; arrow keys move along the lines; zoom
        // changes the stage scale.
        const reading = await evaluate(
          `[...document.querySelectorAll('nerv-work-graph .wg-node[data-node-id]')].map((n) => { const r = n.getBoundingClientRect(); return [Math.round(r.top), Math.round(r.left), n.dataset.nodeId]; }).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map((c) => c[2])`,
        );
        assert.equal(reading[0], 'beta:F-003-T01', 'the pinned Now step reads first: ' + reading.join(' '));
        const firstRow = await evaluate(
          `(() => { const cards = [...document.querySelectorAll('nerv-work-graph .wg-node[data-node-id]')].map((n) => n.getBoundingClientRect()); const top = Math.min(...cards.map((r) => r.top)); return cards.filter((r) => Math.abs(r.top - top) < 1).length; })()`,
        );
        assert.equal(firstRow, Math.min(4, reading.length), 'the first row is packed, no holes');
        const lines = `document.querySelector('[data-testid="wg-stage"]').dataset.lines`;
        // B-221: how many flow lines join the queue depends on how many cards fit a row (the window width): at least one.
        const flows = (await evaluate(lines)).split(' · ')[1];
        assert.match(await evaluate(lines), /^[1-9]\d* dependency · [1-9]\d* flow$/);
        assert.match(
          await evaluate(
            `['wg-lines-deps', 'wg-lines-flow'].map((id) => document.querySelector('[data-testid="' + id + '"] button').getAttribute('aria-label')).join(' ')`,
          ),
          /Dependency[\s\S]*Flow/,
        );
        await evaluate(`document.querySelector('[data-testid="wg-lines-flow"] button').click()`);
        await until(`/· 0 flow$/.test(${lines})`, 5000);
        assert.equal(
          await evaluate(`document.querySelector('[data-testid="wg-lines-flow"] button').getAttribute('aria-checked')`),
          'false',
        );
        await evaluate(`document.querySelector('[data-testid="wg-lines-deps"] button').click()`);
        await until(`${lines} === '0 dependency · 0 flow'`, 5000);
        await evaluate(`document.querySelector('[data-testid="wg-lines-deps"] button').click()`);
        await evaluate(`document.querySelector('[data-testid="wg-lines-flow"] button').click()`);
        // Switched back on, the same flow lines return.
        await until(`${lines}.endsWith(' · ${flows}')`, 5000);
        // B-221: on CI (Linux) this card was missing here while the Mac draws it; the message names what is drawn.
        const drawn = await evaluate(
          `JSON.stringify([...document.querySelectorAll('nerv-work-graph [data-node-id]')].map((n) => n.dataset.nodeId + ' ' + n.className))`,
        );
        assert.ok(drawn.includes('alpha:F-001-T01 wg-node'), 'cards drawn: ' + drawn);
        await evaluate(`document.querySelector('.wg-node[data-node-id="alpha:F-001-T01"]').focus()`);
        await evaluate(
          `document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))`,
        );
        assert.equal(await evaluate(`document.activeElement?.dataset.nodeId`), 'alpha:F-001-T02');
        await evaluate(
          `document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }))`,
        );
        assert.equal(await evaluate(`document.activeElement?.dataset.nodeId`), 'alpha:F-001-T01');
        // F-205-T03: + and 0 on the focused card (the percent buttons are gone).
        await evaluate(
          `document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: '+', bubbles: true }))`,
        );
        await until(`document.querySelector('[data-testid="wg-stage"]').style.transform === 'scale(1.25)'`, 5000);
        await evaluate(
          `document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: '0', bubbles: true }))`,
        );
        await until(`document.querySelector('[data-testid="wg-stage"]').style.transform === 'scale(1)'`, 5000);
        await evaluate(`document.activeElement?.blur()`);
        // Lineage: focusing a step highlights everything it waits for and everything waiting for it; the rest dims.
        await evaluate(`document.querySelector('.wg-node[data-node-id="alpha:F-001-T02"]').focus()`);
        await until(`!!document.querySelector('.wg-node.lineage[data-node-id="alpha:F-001-T01"]')`, 5000);
        assert.equal(await evaluate(`document.querySelectorAll('.wg-node.dim').length > 0`), true);
        // B-201: highlighting moves nothing: plain, lineage, critical, selected and dimmed cards keep one border width
        // and one border style, and dimming eases (a transition on colour), never an instant switch.
        const borders = await evaluate(
          `[...new Set([...document.querySelectorAll('nerv-work-graph .wg-node')].map((n) => { const s = getComputedStyle(n); return s.borderTopWidth + ' ' + s.borderTopStyle; }))]`,
        );
        assert.equal(borders.length, 1, JSON.stringify(borders));
        assert.match(borders[0], / solid$/);
        assert.match(
          await evaluate(`getComputedStyle(document.querySelector('.wg-node.dim .wg-node-title')).transitionProperty`),
          /color|all/,
        );
        // B-211-T01 (owner 2026-12-04): a dimmed card dims every part: its number badge and area place take the muted
        // colour, and its area edge the border colour, not only its title and ID. Colours ease, so wait for them to settle.
        const dimParts = `(() => {
          const n = document.querySelector('.wg-node-box.dim');
          const token = (name) => {
            const probe = document.createElement('i');
            probe.style.color = 'var(' + name + ')';
            n.append(probe);
            const value = getComputedStyle(probe).color;
            probe.remove();
            return value;
          };
          const muted = token('--muted');
          return JSON.stringify({
            rank: getComputedStyle(n.querySelector('.wg-rank')).color === muted,
            place: [...n.querySelectorAll('.wg-area-pos')].every((e) => getComputedStyle(e).color === muted),
            edge: getComputedStyle(n).borderLeftColor === token('--border'),
          });
        })()`;
        await until(`${dimParts} === JSON.stringify({ rank: true, place: true, edge: true })`, 5000).catch(() => {});
        assert.deepEqual(JSON.parse(await evaluate(dimParts)), { rank: true, place: true, edge: true });
        await evaluate(
          `document.querySelector('.wg-node[data-node-id="alpha:F-001-T02"]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`,
        );
        await until(`!document.querySelector('.wg-node.dim')`, 5000);

        // Simple theme keeps the plain skin.
        assert.equal(await evaluate(`document.querySelector('.wg-root').getAttribute('data-skin')`), 'plain');
        // F-164-T28 changed the requirement (rows by dependency depth): every card still carries its queue rank.
        assert.deepEqual(
          await evaluate(`[...document.querySelectorAll('.wg-node .wg-rank')].map(el => el.textContent.trim()).sort()`),
          ['1', '2', '3', '4'],
        );

        // Click a done node to verify detail panel shows actualHours + GitHub source link.
        await evaluate(
          `document.querySelector('.wg-node[data-node-id="alpha:F-001-T01"]').dispatchEvent(new MouseEvent('click', { bubbles: true }))`,
        );
        await until(`!!document.querySelector('[data-testid="wg-detail"]')`, 5000);
        const detailText = await evaluate(`document.querySelector('[data-testid="wg-detail"]').innerText`);
        assert.match(detailText, /1\.5/);
        assert.equal(
          await evaluate(`document.querySelector('[data-testid="wg-detail"] a').href`),
          'https://github.com/example/alpha/blob/abc1234/docs/work/tasks/F-001-T01.json',
        );

        // F-164: the panel renders the step's record inside NERV (sanitised), links it on GitHub, follows a docs
        // link inside the panel, and Escape closes it with focus back on the card.
        await until(`!!document.querySelector('[data-testid="wg-doc-body"] h1')`, 10000);
        assert.equal(
          await evaluate(`document.querySelector('[data-testid="wg-doc-body"] h1').textContent`),
          'Sample record',
        );
        assert.equal(await evaluate(`document.querySelector('[data-testid="wg-doc-body"] b')`), null);
        assert.match(
          await evaluate(`document.querySelector('[data-testid="wg-doc-truncated"]').textContent`),
          /24,000/,
        );
        assert.equal(
          await evaluate(`document.querySelector('[data-testid="wg-doc-external"]').href`),
          'https://github.com/example/alpha/blob/abc1234/docs/work/records/F-001.md',
        );
        assert.equal(await evaluate(`document.activeElement?.dataset.testid`), 'wg-detail');
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe with the task panel open');
        await evaluate(`document.querySelector('[data-testid="wg-doc-body"] a').click()`);
        await until(`document.querySelector('[data-testid="wg-doc-body"] h1')?.textContent === 'The plan'`, 10000);
        await evaluate(
          `document.querySelector('[data-testid="wg-detail"]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`,
        );
        await until(`!document.querySelector('[data-testid="wg-detail"]')`, 5000);
        assert.equal(await evaluate(`document.activeElement?.dataset.nodeId`), 'alpha:F-001-T01');

        // F-164-T25: the areas panel lists the areas in the solution order with progress and problems; a click
        // filters the Workshop to that area, the same click clears it. The Now lane shows pinned steps, each with its project, area and title (B-650).
        await until(`document.querySelectorAll('[data-testid="wg-areas"] button[data-area]').length === 2`, 10000);
        assert.deepEqual(
          await evaluate(
            `[...document.querySelectorAll('[data-testid="wg-areas"] button[data-area]')].map((b) => b.dataset.area)`,
          ),
          ['alpha:api', 'beta:ui'],
        );
        assert.match(
          await evaluate(`document.querySelector('[data-testid="wg-areas"]').innerText`),
          /Invented API[\s\S]*1[\s\S]*1[\s\S]*2 h/,
        );
        assert.match(
          await evaluate(`document.querySelector('[data-testid="wg-areas"]').innerText`),
          /invented area problem/,
        );
        assert.match(
          await evaluate(`document.querySelector('[data-testid="wg-now"]').innerText`),
          /Invented UI[\s\S]*Waiting on unreadable gamma/,
        );
        // F-164-T36 (owner 2026-12-04, replaces T25's filter): a click picks the area, and the area's cards show their
        // place inside it beside their number in the whole queue. F-164-T39 (deliberate, owner 2026-12-04): the click
        // hides the other areas' cards (hover dims them, test/workshop-area-pick.browser.mjs).
        const nodeIds = `[...document.querySelectorAll('nerv-work-graph .wg-node')].map((n) => n.dataset.nodeId)`;
        const rankOf = `Object.fromEntries([...document.querySelectorAll('nerv-work-graph .wg-node')].map((n) => [n.dataset.nodeId, n.querySelector('.wg-rank')?.textContent.trim()]))`;
        const ranksBefore = await evaluate(rankOf);
        await evaluate(`document.querySelector('[data-testid="wg-areas"] button[data-area="alpha:api"]').click()`);
        await until(`${nodeIds}.length === 2`, 10000);
        assert.deepEqual((await evaluate(nodeIds)).sort(), ['alpha:F-001-T01', 'alpha:F-001-T02']);
        const ranksAfter = await evaluate(rankOf);
        for (const id of Object.keys(ranksAfter))
          assert.equal(ranksAfter[id], ranksBefore[id], `${id} keeps its number`);
        // B-209: the finished step comes after the open one, so the open step is first in its area.
        assert.deepEqual(
          JSON.parse(
            await evaluate(
              `JSON.stringify(Object.fromEntries([...document.querySelectorAll('nerv-work-graph .wg-node')].map((n) => [n.dataset.nodeId, n.querySelector('.wg-area-pos [aria-hidden="true"]')?.textContent.trim()])))`,
            ),
          ),
          { 'alpha:F-001-T02': '1/2', 'alpha:F-001-T01': '2/2' },
        );
        // B-208-T01 (owner 2026-12-04, "pushes 3.5h out of borders"): the place reads "1/2", its full words for screen
        // readers and in the title, and the card's top line, hours included, stays inside the card.
        assert.deepEqual(
          JSON.parse(
            await evaluate(`(() => {
              const n = document.querySelector('nerv-work-graph .wg-node[data-node-id="alpha:F-001-T02"]');
              const box = n.getBoundingClientRect();
              const meta = n.querySelector('.wg-node-meta').getBoundingClientRect();
              const pos = n.querySelector('.wg-area-pos');
              return JSON.stringify({ title: pos.getAttribute('title'), sr: pos.querySelector('.wg-sr')?.textContent.trim(), fits: meta.right <= box.right });
            })()`),
          ),
          { title: '#1 of 2 in this area', sr: '#1 of 2 in this area', fits: true },
        );
        assert.equal(
          await evaluate(
            `document.querySelector('[data-testid="wg-areas"] button[data-area="alpha:api"]').getAttribute('aria-pressed')`,
          ),
          'true',
        );
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe with an area picked and the others hidden');
        await evaluate(`document.querySelector('[data-testid="wg-areas"] button[data-area="alpha:api"]').click()`);
        await until(`${nodeIds}.length === 4`, 10000);

        // Goal filter ("time to reach goal"). F-164-T62 (deliberate): the filter is a type-to-search combobox.
        const goalBox = `document.querySelector('[data-testid="wg-filter-goal"] input[role="combobox"]')`;
        // B-221: the options render a moment after the input event; wait for the one to pick, then click it.
        const option = (/** @type {string} */ v) =>
          `[...document.querySelectorAll('[role="option"]')].find((o) => o.textContent.trim().startsWith(${JSON.stringify(v)}))`;
        const goalPick = async (/** @type {string} */ v) => {
          await evaluate(
            `(() => { const i = ${goalBox}; i.focus(); i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); })()`,
          );
          await until(`!!${option(v)}`, 5000);
          await evaluate(`${option(v)}.click()`);
        };
        await goalPick('beta:F-002-T01');
        await until(`!!document.querySelector('[data-testid="wg-goal-summary"]')`, 10000);
        assert.match(await evaluate(`document.querySelector('[data-testid="wg-goal-summary"]').innerText`), /2\.5/);
        // B-191: with a goal chosen, the Goal select still lists every step — options come from the unfiltered graph.
        await evaluate(
          `(() => { const i = ${goalBox}; i.focus(); i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); })()`,
        );
        await until(`!!${option('beta:F-003-T01')}`, 5000).catch(() => {});
        assert.match(
          await evaluate(
            `(() => { const v = [...document.querySelectorAll('[role="option"]')].map((o) => o.textContent.trim()).join(','); ${goalBox}.blur(); return v; })()`,
          ),
          /beta:F-003-T01/,
          'another goal stays selectable without clearing first',
        );

        // Clear goal filter back to full graph.
        await goalPick('None');
        await until(`!document.querySelector('[data-testid="wg-goal-summary"]')`, 10000);

        // Axe check in Simple dark.
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'Simple dark axe');

        // Switch to Eva dark -> skill-tree skin active with all 4 states & glyphs.
        await choose(evaluate, SELECT.theme, 'eva');
        await until(`document.querySelector('.wg-root').getAttribute('data-skin') === 'eva-skill-tree'`, 5000);
        assert.equal(await evaluate(`document.querySelectorAll('.wg-eva-glyph').length`), 4);
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'Eva dark axe');

        // Eva light -> axe clean.
        await choose(evaluate, SELECT.mode, 'light');
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'Eva light axe');
        const openPanel = async () => {
          await evaluate(`document.querySelector('.wg-node[data-node-id="alpha:F-001-T01"]').click()`);
          await until(`!!document.querySelector('[data-testid="wg-doc-body"] h1')`, 10000);
        };
        const closePanel = async () => {
          await evaluate(`document.querySelector('[data-testid="wg-panel-close"]').click()`);
          await until(`!document.querySelector('[data-testid="wg-detail"]')`, 5000);
        };
        await openPanel();
        // The panel lies over the cards at its place; the cards were measured whole just before it opened.
        const under = { '.wg-node': 'under the open panel, measured before it opened' };
        assert.deepEqual(
          await evaluate(axeRun('nerv-live-index-card', under)),
          NO_FINDINGS,
          'Eva light axe with the task panel open',
        );
        await closePanel();

        // F-197-T01 (requirement changed, owner 2026-12-10: the Tree lists all open work as project › area › record ›
        // step; F-164-T07's critical-path tree and its goal picker are gone, the toolbar's Goal filter narrows it):
        // folded by default with each row's open steps and hours left, the critical path marked, done steps folded to
        // "✓ n done" that opens by click; axe clean; a step opens the task panel.
        await evaluate(`document.querySelector('[data-testid="wg-view-tree"] button').click()`);
        await until(`!!document.querySelector('[data-testid="wg-tree"]')`, 5000);
        assert.equal(
          await evaluate(`document.querySelector('[data-testid="wg-view-tree"] button').getAttribute('aria-pressed')`),
          'true',
        );
        assert.equal(
          await evaluate(`!!document.querySelector('[data-testid="wg-tree-goal"]')`),
          false,
          'no goal picker',
        );
        const group = (key) => `document.querySelector('[data-testid="wg-tree-group"][data-key="${key}"]')`;
        assert.deepEqual(
          await evaluate(
            `[...document.querySelectorAll('[data-testid="wg-tree-group"]')].map((g) => [g.dataset.key, g.getAttribute('aria-expanded'), g.classList.contains('critical')])`,
          ),
          // In queue order: beta's first step comes first.
          [
            ['p:beta', 'false', true],
            ['p:alpha', 'false', true],
          ],
        );
        assert.match(await evaluate(`${group('p:alpha')}.textContent`), /1 open · 2 h left/);
        for (const key of ['p:alpha', 'a:alpha:api', 'r:alpha:api:F-001']) {
          await until(`!!${group(key)}`, 5000);
          await evaluate(`${group(key)}.click()`);
          await until(`${group(key)}.getAttribute('aria-expanded') === 'true'`, 5000);
        }
        await until(`!!document.querySelector('.wg-tree-card.critical[data-node-id="alpha:F-001-T02"]')`, 5000);
        const done = `document.querySelector('[data-testid="wg-tree-done"]')`;
        assert.equal(await evaluate(`${done}.getAttribute('aria-expanded')`), 'false');
        assert.match(await evaluate(`${done}.textContent`), /1 done/);
        assert.equal(
          await evaluate(`!!document.querySelector('.wg-tree-card[data-node-id="alpha:F-001-T01"]')`),
          false,
        );
        await evaluate(`${done}.click()`);
        await until(`!!document.querySelector('.wg-tree-card[data-node-id="alpha:F-001-T01"]')`, 5000);
        assert.equal(await evaluate(`${done}.getAttribute('aria-expanded')`), 'true');
        // B-203: a tree row is one line (state dot, ID, title cut with its full text as a tooltip, hours), at most 32 px.
        assert.deepEqual(
          await evaluate(
            `[...document.querySelectorAll('.wg-tree-row')].filter((li) => li.getBoundingClientRect().height > 32).length`,
          ),
          0,
        );
        assert.equal(
          await evaluate(
            `[...document.querySelectorAll('.wg-tree-card .wg-node-title')].every((s) => s.getAttribute('title')?.length > 0)`,
          ),
          true,
        );
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'Eva light axe on the tree');
        // A project folds by its row again, and a card opens the same task panel.
        await evaluate(`${group('p:alpha')}.click()`);
        await until(`!document.querySelector('.wg-tree-card[data-node-id="alpha:F-001-T02"]')`, 5000);
        await evaluate(`${group('p:alpha')}.click()`);
        await until(`!!document.querySelector('.wg-tree-card[data-node-id="alpha:F-001-T02"]')`, 5000);
        await evaluate(`document.querySelector('.wg-tree-card[data-node-id="alpha:F-001-T02"]').click()`);
        await until(`!!document.querySelector('[data-testid="wg-detail"]')`, 5000);
        await closePanel();
        await evaluate(`document.querySelector('[data-testid="wg-view-graph"] button').click()`);
        await until(`!!document.querySelector('[data-testid="wg-svg-wrap"]')`, 5000);

        // Reduced motion removes node transitions.
        await page('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
        assert.equal(
          await evaluate(`getComputedStyle(document.querySelector('.wg-node-box')).transitionDuration`),
          '0s',
        );

        // Phone width (320px): hides SVG drawing, shows text list, zero horizontal overflow.
        await page('Emulation.setDeviceMetricsOverride', {
          width: 320,
          height: 740,
          deviceScaleFactor: 1,
          mobile: true,
        });
        await new Promise((done) => setTimeout(done, 120));
        // F-164: on the phone the graph is one column in queue order, top to bottom.
        await until(
          `new Set([...document.querySelectorAll('nerv-work-graph .wg-node')].map(el => el.style.left)).size === 1`,
          5000,
        );
        assert.equal(await evaluate(`document.documentElement.scrollWidth <= window.innerWidth`), true);
        // F-164: on the phone the task panel is full screen, axe clean, no sideways scroll. F-178-T04: the panel is
        // Bricks' side sheet, measured as the sheet (its box draws a 1 px leading border inside that width).
        await openPanel();
        assert.equal(
          await evaluate(
            `Math.round(document.querySelector('[data-testid="wg-detail"]').closest('dialog').getBoundingClientRect().width)`,
          ),
          320,
        );
        assert.equal(await evaluate(`document.documentElement.scrollWidth <= window.innerWidth`), true);
        // B-221: the record's text runs past the bottom of the phone screen; axe reads the cut-off part as covered.
        // textContrast measures it instead.
        assert.deepEqual(
          await evaluate(axeRun('nerv-live-index-card', { '.wg-doc-body': 'measured with textContrast below' })),
          NO_FINDINGS,
          'phone axe with the task panel open',
        );
        assert.deepEqual(await evaluate(textContrast('.wg-doc-body')), [], 'the record text contrast on the phone');
        await closePanel();

        // F-149-T01: the charts draw the same work_graph answer as bricks charts with their data tables.
        // F-166-T13 (deliberate, owner 2026-12-05): the Charts tab is gone; the charts are on the Summary tab.
        assert.equal(await evaluate(`!!document.querySelector('[data-testid="li-tab-charts"]')`), false);
        await evaluate(`document.querySelector('[data-testid="li-tab-summary"]').click()`);
        await until(`!!document.querySelector('[data-testid="li-charts"] bx-stacked-bar-chart svg')`, 30000);
        assert.equal(
          await evaluate(`document.documentElement.scrollWidth <= window.innerWidth`),
          true,
          'charts fit 320 px',
        );
        const tables = await evaluate(
          `[...document.querySelectorAll('[data-testid="li-charts"] table')].map(t => [...t.querySelectorAll('tbody tr')].map(r => [...r.children].map(c => c.textContent.trim()).join('|')))`,
        );
        assert.deepEqual(
          tables[0].map((r) => r.split('|').slice(0, 2).join('|')),
          ['Available|1', 'Blocked|1', 'Locked|1', 'Total|3'],
        );
        assert.equal(tables[1].length, 2, 'one table row per repository');
        assert.match(tables[1][0], /^Alpha Works\|/);
        assert.match(tables[1][1], /^Beta\|/);
        // F-149-T06 (deliberate, the coordinator serves merged PRs now): without the work_stats read the chart says why.
        assert.match(
          await evaluate(`document.querySelector('[data-testid="li-charts"]').innerText`),
          /Merged PRs unavailable/,
        );
        for (const mode of ['dark', 'light']) {
          for (const theme of ['simple', 'eva']) {
            await choose(evaluate, SELECT.theme, theme);
            await choose(evaluate, SELECT.mode, mode);
            assert.deepEqual(await evaluate(CHARTS_AXE), NO_FINDINGS, `charts ${theme} ${mode} axe`);
            assert.deepEqual(
              await evaluate(textContrast('[data-testid="li-charts"]')),
              [],
              `charts ${theme} ${mode} text`,
            );
          }
        }
        // F-149-T03: where there is room the two charts sit side by side, and the steps chart is vertical (columns):
        // its repository labels run along the bottom, not down the side. Italian too.
        await page('Emulation.setDeviceMetricsOverride', {
          width: 1200,
          height: 900,
          deviceScaleFactor: 1,
          mobile: false,
        });
        await until(
          `(() => { const [a, b] = [...document.querySelectorAll('[data-testid="li-charts"] > *')].map(e => e.getBoundingClientRect()); return Math.abs(a.top - b.top) < 1 && b.left > a.right; })()`,
          5000,
        );
        // F-149-T05 (requirement changed): a project with an icon is labelled by the icon, its name on hover.
        const repoLabels = await evaluate(
          `[...document.querySelectorAll('[data-testid="li-charts"] bx-stacked-bar-chart svg text')].filter(t => ['Alpha Works', 'Beta'].includes(t.classList.contains('bx-chart-icon') ? t.querySelector('title')?.textContent : t.textContent.trim())).map(t => { const r = t.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top)]; })`,
        );
        assert.equal(repoLabels.length, 2, 'one axis label per repository');
        assert.ok(repoLabels[1][0] > repoLabels[0][0], 'repositories run left to right: vertical bars');
        assert.equal(await evaluate(`document.documentElement.scrollWidth <= window.innerWidth`), true);
        for (const mode of ['dark', 'light']) {
          await choose(evaluate, SELECT.mode, mode);
          assert.deepEqual(await evaluate(CHARTS_AXE), NO_FINDINGS, `side-by-side charts ${mode} axe`);
          assert.deepEqual(
            await evaluate(textContrast('[data-testid="li-charts"]')),
            [],
            `side-by-side charts ${mode} text`,
          );
        }
        await choose(evaluate, SELECT.lang, 'it');
        await until(
          `(document.querySelector('[data-testid="li-charts"]')?.textContent || '').includes('Passi per repository')`,
          5000,
        );
        assert.deepEqual(await evaluate(CHARTS_AXE), NO_FINDINGS, 'side-by-side charts Italian axe');
        await choose(evaluate, SELECT.lang, 'en');
        await evaluate(`document.querySelector('[data-testid="li-tab-graph"]').click()`);

        // Offline state: stop index, refresh -> reports it honestly, never empty work. F-196-T02 (deliberate): the graph
        // stays from the last good index and one line says why, where the status said the index was not running.
        await page('Emulation.setDeviceMetricsOverride', {
          width: 1200,
          height: 900,
          deviceScaleFactor: 1,
          mobile: false,
        });
        await closeIndex();
        await evaluate(`document.querySelector('[data-testid="ws-refresh"] button').click()`);
        await until(
          `(document.querySelector('[data-testid="li-stale"]')?.innerText || '').includes('cannot be reached')`,
          30000,
        );
        assert.ok(await evaluate(`!!document.querySelector('nerv-work-graph [data-node-id]')`), 'the graph stays');
        assert.deepEqual(errors, []);
      });
    } finally {
      api.close();
      api.closeAllConnections();
      await tools.close();
      await closeIndex().catch(() => {});
      store.close();
      rmSync(root, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    }
  },
);

// B-189: the whole-solution answer (~1.6 MB, 841 nodes) through the real tools process and GET /api/live-index/graph.
// Before the fix the tools process dropped the oversized structured answer and the Workshop showed "work_graph sent
// no structured answer"; here it must render every node, pass axe, and fall back to the text list at phone width.
function fakeBigIndex() {
  const big = makeBigGraph();
  const s = createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => (raw += d));
    req.on('end', () => {
      const m = JSON.parse(raw);
      if (m.id === undefined) return res.writeHead(202).end();
      const json = (result) =>
        res.setHeader('content-type', 'application/json').end(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }));
      if (m.method === 'initialize') return json({ protocolVersion: '2025-06-18', capabilities: { tools: {} } });
      if (m.method === 'tools/list') return json({ tools: TOOLS });
      const a =
        m.params.name === 'work_graph' ? big : { version: 1, snapshot: SNAPSHOT, unknown: [], steps: [], items: [] };
      json({ content: [{ type: 'text', text: JSON.stringify(a) }], structuredContent: a });
    });
  });
  return new Promise((done) => s.listen(0, '127.0.0.1', () => done(s)));
}

test(
  'B-189: Workshop renders the ~1.6 MB whole-solution graph (841 nodes), passes axe and the phone text fallback',
  { timeout: 180000 },
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-wg-big-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-wg-big-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const index = /** @type {import('node:http').Server} */ (await fakeBigIndex());
    const url = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (index.address()).port}/mcp`;
    writeFileSync(
      join(home, 'config.json'),
      JSON.stringify({
        tools: {
          mcp: [{ id: 'coordinator', url }],
          grants: TOOLS.map((t) => ({
            server: 'coordinator',
            tool: t.name,
            effect: 'read',
            eva: '00',
            fingerprint: fingerprint(t),
          })),
        },
      }),
    );
    const tools = new ProcessClient(new URL('../src/tools-process.ts', import.meta.url), [home], 'tools', 30_000);
    const store = Object.assign(new Store(':memory:'), {
      // F-167-T01: the header's language select saves NERV's language; this service keeps it in memory.
      setLanguage: async (language) => ({ language }),
      liveIndex: () => readLiveIndex({ home, toolsProcess: () => tools }),
      liveIndexGraph: (q) => readLiveIndexGraph({ home, toolsProcess: () => tools }, q),
      liveIndexRecord: (ref) => readLiveIndexRecord({ home, toolsProcess: () => tools }, ref),
    });
    const token = 't'.repeat(32);
    const api = makeServer(store, token, { webRoot: root, language: 'en', timeZone: 'Europe/Rome' });
    await new Promise((done) => api.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (api.address()).port}`;
    const closeIndex = () =>
      new Promise((done) => {
        index.close(() => done(undefined));
        index.closeAllConnections();
      });

    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        await until(`!!document.querySelector('[data-testid="li-tab-graph"]')`, 30000);
        await choose(evaluate, SELECT.theme, 'simple');

        // Switch to Workshop: the oversized answer must render every node, never the "no structured answer" error.
        await evaluate(`document.querySelector('[data-testid="li-tab-graph"]').click()`);
        // F-205-T02 (deliberate): the first 50 steps are drawn, the others as the reader scrolls; one line says which.
        await until(`document.querySelectorAll('nerv-work-graph .wg-node').length === 50`, 60000);
        // F-164: the view controls and that line in Italian.
        await evaluate(
          `(() => { const s = document.querySelectorAll('nerv-dashboard select')[${SELECT.lang}]; s.value = 'it'; s.dispatchEvent(new Event('change')); })()`,
        );
        await until(
          `document.querySelector('[data-testid="wg-show-done"] button')?.getAttribute('aria-label') === 'Mostra fatti'`,
          5000,
        );
        assert.equal(
          await evaluate(`document.querySelector('[data-testid="wg-collapse-all"] button').getAttribute('aria-label')`),
          'Comprimi tutto',
        );
        assert.equal(
          await evaluate(`document.querySelector('[data-testid="wg-expand-all"] button').getAttribute('aria-label')`),
          'Espandi tutto',
        );
        assert.match(
          await evaluate(`document.querySelector('[data-testid="wg-window-pos"]').textContent`),
          /^Passi da 1 a 50 di \d+$/,
        );
        await evaluate(
          `(() => { const s = document.querySelectorAll('nerv-dashboard select')[${SELECT.lang}]; s.value = 'en'; s.dispatchEvent(new Event('change')); })()`,
        );
        await until(
          `document.querySelector('[data-testid="wg-show-done"] button')?.getAttribute('aria-label') === 'Show done'`,
          5000,
        );
        assert.match(
          await evaluate(`document.querySelector('[data-testid="wg-window-pos"]').textContent`),
          /^Steps 1 to 50 of \d+$/,
        );
        await evaluate(`document.querySelector('[data-testid="wg-show-done"] button').click()`);
        await until(
          `document.querySelector('[data-testid="wg-window-pos"]').textContent.trim() === 'Steps 1 to 50 of ${BIG_NODE_COUNT}'`,
          60000,
        );
        assert.equal(
          await evaluate(`(document.querySelector('[data-testid="wg-status"]')?.innerText || '').trim()`),
          '',
          'no error status: the graph rendered',
        );
        // B-217: the line canvas covers only what can be seen (it was the whole 22,000 px stage, redrawn on every
        // hover); scrolled to the end, it follows and still draws the lines there.
        const canvas = `document.querySelector('nerv-work-graph canvas')`;
        assert.ok(
          await evaluate(`${canvas}.height <= innerHeight + 1000 && ${canvas}.width <= innerWidth + 1000`),
          await evaluate(`${canvas}.width + 'x' + ${canvas}.height`),
        );
        await evaluate(
          `(() => { const v = document.querySelector('[data-testid="wg-view"]'); v.scrollTop = v.scrollHeight; scrollTo(0, document.body.scrollHeight); })()`,
        );
        await until(`${canvas}.offsetTop > 2000`, 5000);
        await until(
          `(() => { const c = ${canvas}; const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; for (let i = 3; i < d.length; i += 4) if (d[i]) return true; return false; })()`,
          5000,
        );
        // B-315: a hover marks the card's lineage; it does not format every card's forecast start again (thousands of
        // dates per hover, over a second each with 1,645 cards). The page's clock may format a few.
        await evaluate(`(() => {
          const d = Object.getOwnPropertyDescriptor(Intl.DateTimeFormat.prototype, 'format');
          window.__formatted = 0;
          window.__hovered = false;
          Object.defineProperty(Intl.DateTimeFormat.prototype, 'format', { configurable: true, get() { window.__formatted++; return d.get.call(this); } });
          document.querySelectorAll('nerv-work-graph .wg-node')[40].dispatchEvent(new MouseEvent('mouseenter'));
          requestAnimationFrame(() => requestAnimationFrame(() => {
            window.__hovered = true;
            Object.defineProperty(Intl.DateTimeFormat.prototype, 'format', d);
          }));
        })()`);
        await until(`window.__hovered`, 60000);
        const formatted = await evaluate(`window.__formatted`);
        assert.ok(formatted < 50, `dates formatted for one hover: ${formatted}`);
        await evaluate(
          `document.querySelectorAll('nerv-work-graph .wg-node')[40].dispatchEvent(new MouseEvent('mouseleave'))`,
        );

        // Axe on the card in Simple dark.
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'Simple dark axe on the whole-solution graph');

        // Phone width (320px): SVG hidden, text list shown, zero horizontal overflow.
        await page('Emulation.setDeviceMetricsOverride', {
          width: 320,
          height: 740,
          deviceScaleFactor: 1,
          mobile: true,
        });
        await new Promise((done) => setTimeout(done, 200));
        // F-164: on the phone the graph is one column in queue order, top to bottom.
        await until(
          `new Set([...document.querySelectorAll('nerv-work-graph .wg-node')].map(el => el.style.left)).size === 1`,
          5000,
        );
        assert.equal(await evaluate(`document.documentElement.scrollWidth <= window.innerWidth`), true);
        assert.deepEqual(errors, []);
      });
    } finally {
      api.close();
      api.closeAllConnections();
      await tools.close();
      await closeIndex().catch(() => {});
      store.close();
      rmSync(root, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    }
  },
);
