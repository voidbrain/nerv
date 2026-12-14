// F-159-T07 across the join with 🏗️ Blueprints: NERV's own McpClient calls a stand-in Blueprints server whose
// `bom_check` answers the contract Blueprints pins (test/fixtures/blueprints-bom-check-answer.json is a byte copy of
// Blueprints' test/fixtures/bom-check-answer.json, blueprints:F-002-T02), and the granted call delivers its `inbox`
// text as one inbox item. Invented data only.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, test } from 'node:test';
import { bomCheckInbox, BLUEPRINTS_SERVER } from '../src/blueprints-bom.ts';
import { McpClient } from '../src/mcp.ts';
import type { ProcessClient } from '../src/process-client.ts';
import { callGrantedMcp } from '../src/runtime-tools.ts';

const CONTRACT = JSON.parse(
  readFileSync(new URL('fixtures/blueprints-bom-check-answer.json', import.meta.url), 'utf8'),
) as { inbox: string };
const FAKE = new URL('fixtures/fake-blueprints-mcp.mjs', import.meta.url).pathname;

const clients: McpClient[] = [];
after(() => clients.forEach((c) => c.close()));

// The tools process's `tools.call` answer, made by NERV's real stdio client against the stand-in server.
function toolsProcessFor(args: string[]) {
  const client = new McpClient({ id: BLUEPRINTS_SERVER, command: process.execPath, args: [FAKE, ...args] });
  clients.push(client);
  return () =>
    ({
      call: async (_method: string, params: { tool: string; args: Record<string, unknown> }) => {
        const r = await client.callTool(params.tool, params.args);
        return r.isError ? { error: r.text } : { text: r.text, structured: r.structured };
      },
    }) as unknown as ProcessClient;
}

function nervousRecorder(failBrief = false) {
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  const nervous = {
    call: async (method: string, params: Record<string, unknown>) => {
      calls.push({ method, params });
      if (failBrief && method === 'inbox.brief') throw new Error('database is locked');
      return {};
    },
  } as unknown as ProcessClient;
  return { nervous, calls };
}

const grant = (server = BLUEPRINTS_SERVER, tool = 'bom_check') => ({ server, tool, fingerprint: 'f' });

async function run(options: { args?: string[]; server?: string; failBrief?: boolean } = {}) {
  const { nervous, calls } = nervousRecorder(options.failBrief);
  const out = await callGrantedMcp({
    nervous,
    toolsProcess: toolsProcessFor(options.args ?? []),
    sortieId: 's1',
    actionId: 'a1',
    tool: `${options.server ?? BLUEPRINTS_SERVER}.bom_check`,
    granted: grant(options.server),
    args: { blueprint: 'toy-glider' },
  });
  return { out, calls };
}

test('F-159-T07: a granted bom_check that finds parts missing delivers its inbox text once, then finishes', async () => {
  const { out, calls } = await run();
  assert.equal(out.error, undefined);
  assert.deepEqual(
    calls.map((c) => c.method),
    ['inbox.brief', 'actions.finished'],
  );
  assert.deepEqual(calls[0]!.params, { message: CONTRACT.inbox });
  assert.match(CONTRACT.inbox, /still lacks 3 parts/);
});

test('F-159-T07: nothing missing, or another server answering an inbox field, delivers nothing', async () => {
  assert.deepEqual(
    (await run({ args: ['--complete'] })).calls.map((c) => c.method),
    ['actions.finished'],
  );
  assert.deepEqual(
    (await run({ server: 'grover' })).calls.map((c) => c.method),
    ['actions.finished'],
  );
});

test('F-159-T07: an inbox item that cannot be written makes the call an error the ledger records', async () => {
  const { out, calls } = await run({ failBrief: true });
  assert.match(out.error ?? '', /bom_check answered, but its inbox item could not be written: database is locked/);
  assert.equal(calls[1]!.method, 'actions.finished');
  assert.match(String(calls[1]!.params.error), /could not be written/);
});

test('F-159-T07: only a well-formed answer is delivered; a long text is cut to the inbox bound', () => {
  const g = grant();
  assert.equal(bomCheckInbox(g, CONTRACT), CONTRACT.inbox);
  assert.equal(bomCheckInbox(g, { ...CONTRACT, inbox: null }), undefined);
  for (const bad of [undefined, null, 'text', [], { inbox: 3 }, { inbox: '' }, { inbox: '   ' }]) {
    assert.equal(bomCheckInbox(g, bad), undefined, JSON.stringify(bad));
  }
  assert.equal(bomCheckInbox(grant(BLUEPRINTS_SERVER, 'blueprint_lookup'), CONTRACT), undefined);
  const long = bomCheckInbox(g, { inbox: 'x'.repeat(5000) })!;
  assert.equal(long.length, 4000);
  assert.ok(long.endsWith('…'));
});
