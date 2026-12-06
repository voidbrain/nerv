// @ts-check
// F-129-T02: the dashboard's sortie view shows each model round (who thought, with which model, for how long) as a row
// among the EVA rows, in event order. A real Runtime against a fake OpenAI-compatible model, its sortie answer (what
// GET /api/sorties/:id serves) rendered by the dashboard's own code. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseHTML } from 'linkedom';
import { Runtime } from '../src/runtime.ts';
import { Store, OWNER_SOURCE } from '../src/store.ts';

const live = readFileSync('web/public/dashboard/live.js', 'utf8');
const dash = readFileSync('web/public/dashboard/dashboard.js', 'utf8');
const between = (src, from, to) => src.slice(src.indexOf(from), src.indexOf(to));

/** The sortie view as the live dashboard renders it: live.js maps the API answer, dashboard.js draws the plan. */
function render(api) {
  const { document } = parseHTML('<html><body><div id="detail"></div><div id="detail-sub"></div></body></html>');
  const code = `${dash.slice(dash.indexOf('function esc('), dash.indexOf('\n', dash.indexOf('function esc(')))}
${between(dash, 'function formatDurationMs', '/* ================= RENDER: sorties')}
${between(dash, 'function renderDetail', '/* ================= RENDER: right column')}
const SCROLLS={syncThreshold:80},pilotStage=()=>'prototype',seatName=s=>s,syncFormula=()=>'';
const window={},state={},short=id=>'S-'+id.slice(0,4).toUpperCase(),detailCache={},TOOLS={},known=new Map(),consulted=new Set(),phaseOf=new Map(),advisedBy=new Map(),forwardedTo=new Map(),originOf=new Map(),remoteSorties=new Map();
window.renderDetail=renderDetail;
${between(live, '  function mapStatus', '  function toApproval')}
${between(live, '  const baseDetail = window.renderDetail;', '  window.renderBudget =')}
detailCache[api.id]=api;
window.renderDetail(toSortie({id:api.id,status:api.status==='open'?'open':api.status,source:'misato',patterns:[],title:api.title,created:api.created}));`;
  new Function('document', 'api', code)(document, api);
  return document;
}
const rowsOf = (document) =>
  [...document.querySelectorAll('#detail .plan ol > li')].map((li) => ({
    round: li.classList.contains('round'),
    text: li.textContent.replace(/\s+/g, ' ').trim(),
  }));

test('F-129-T02: one row per model round with role, model and duration, in event order with the EVA rows', async () => {
  const plans = [
    '{"action":{"tool":"reminders.list","args":{}}}',
    '{"action":{"tool":"docs.list","args":{}}}',
    '{"reply":"Nothing is due."}',
  ];
  let planned = 0;
  const s = createServer((req, res) => {
    let raw = '';
    req
      .on('data', (c) => (raw += c))
      .on('end', () => {
        setTimeout(() => {
          const r = JSON.parse(raw);
          const out = r.messages[0].content.startsWith('You are a consultant')
            ? 'Read the lists first.'
            : plans[Math.min(planned++, plans.length - 1)];
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify({ model: r.model, choices: [{ message: { content: out }, finish_reason: 'stop' }] }));
        }, 5);
      });
  });
  await new Promise((d) => s.listen(0, '127.0.0.1', () => d(undefined)));
  const url = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (s.address()).port}/v1`;
  const home = mkdtempSync(join(tmpdir(), 'nerv-thinking-rows-'));
  writeFileSync(
    join(home, 'config.json'),
    JSON.stringify({
      models: {
        local: { baseUrl: url, model: 'planner-model' },
        roles: { misato: { route: 'local' }, consultant: { model: 'advisor-model' } },
      },
    }),
  );
  const rt = new Runtime(join(home, 'nerv.sqlite'), undefined, home);
  try {
    await rt.ready();
    const out = await rt.chat('What is on my lists?', 'cli');
    const rows = rowsOf(render(await rt.sortie(out.sortieId)));
    assert.deepEqual(
      rows.map((r) => (r.round ? r.text.replace(/ · [\d.]+ m?s$/, '') : r.text.match(/(reminders|docs)\.list/)?.[0])),
      [
        'Consultant thinking · advisor-model',
        'Misato thinking · planner-model',
        'reminders.list',
        'Misato thinking · planner-model',
        'docs.list',
        'Misato thinking · planner-model',
      ],
      JSON.stringify(rows),
    );
    assert.ok(
      rows.filter((r) => r.round).every((r) => / · [\d.]+ m?s$/.test(r.text)),
      'each round says how long',
    );
  } finally {
    await rt.close();
    await new Promise((d) => {
      s.close(() => d(undefined));
      s.closeAllConnections();
    });
    rmSync(home, { recursive: true, force: true });
  }
});

test('F-129-T02: a round with no recorded model shows the role only', () => {
  const store = new Store(':memory:');
  try {
    const id = store.ledger.openSortie(OWNER_SOURCE, 'Older sortie', 'trusted');
    // As the runtime records it: the action first, then the step that proposed it, naming it.
    const { actionId } = store.ledger.propose(id, { tool: 'reminders.list', args: {}, stage: 'production' });
    store.ledger.note(id, 'misato.step', {
      step: /** @type {any} */ ({ outcome: 'grant', tool: 'reminders.list' }),
      actionId,
      durationMs: 1200,
    });
    const rows = rowsOf(render(store.ledger.sortie(id)));
    assert.equal(rows[0]?.round, true, JSON.stringify(rows));
    assert.equal(rows[0]?.text, 'Misato thinking · 1 s');
    assert.equal(rows[1]?.round, false);
  } finally {
    store.close();
  }
});
