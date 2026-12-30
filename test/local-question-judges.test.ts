// F-011-T20: a question sent as Local and the judges of what it leads to. A real Runtime, a stand-in local judge and a
// stand-in cloud judge; the tool is a grant of an invented server that is never started. Invented data, no real call.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ActReply, OwnerAction } from '../src/runtime-api.ts';
import { cloudJudges } from '../src/cloud-judges.ts';
import { Runtime } from '../src/runtime.ts';
import { SeatPool } from '../src/seat-pool.ts';

type Vote = 'approve' | 'reject';

async function base(t: TestContext, options: { shadow: boolean; here?: Vote; language?: 'it' }) {
  let cloud = 0;
  const serve = async (vote: () => Vote) => {
    const server = createServer((req, res) => {
      req.resume().on('end', () => {
        res.setHeader('content-type', 'application/json');
        const content = JSON.stringify({ vote: vote(), reason: 'looked at it', confidence: 1 });
        res.end(JSON.stringify({ choices: [{ message: { content }, finish_reason: 'stop' }] }));
      });
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    t.after(() => {
      server.closeAllConnections();
      server.close();
    });
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  };
  const home = mkdtempSync(join(tmpdir(), 'nerv-local-judges-'));
  const grant = { server: 'custom', effect: 'write-external', eva: '02', fingerprint: '0123456789abcdef' };
  writeFileSync(
    join(home, 'config.json'),
    JSON.stringify({
      ...(options.language ? { language: options.language } : {}),
      models: { local: { baseUrl: await serve(() => options.here ?? 'approve'), model: 'invented-model' } },
      tools: { mcp: [{ id: 'custom', command: 'node', args: [] }], grants: [{ ...grant, tool: 'note' }] },
    }),
  );
  const runtime = new Runtime(join(home, 'nerv.sqlite'), undefined, home);
  t.after(async () => {
    await runtime.close();
    rmSync(home, { recursive: true, force: true });
  });
  await runtime.ready();
  const entry = {
    id: 'far',
    provider: 'openrouter',
    baseUrl: await serve(() => (cloud++, 'approve')),
    model: 'invented',
  };
  runtime.useSeatPool(new SeatPool([{ ...entry, shadow: options.shadow }], () => 'invented-key'), 5000);
  const note = { tool: 'custom.note', args: { text: 'zanzibar' } };
  const judged = async (route?: string, action: Pick<OwnerAction, 'tool' | 'args'> = note) => {
    const sortieId = (await runtime.nervous.call('sorties.open', {
      title: 'Write a note',
      source: 'misato',
    })) as string;
    const payload = { text: 'Write a note', ...(route ? { route } : {}) };
    await runtime.nervous.call('misato.note', { sortieId, kind: 'misato.request', payload });
    const { approvalsController: gate } = runtime as unknown as {
      approvalsController: { gate(id: string, action: OwnerAction): Promise<ActReply> };
    };
    return gate.gate(sortieId, { request: 'Write a note', ...action });
  };
  return { judged, cloud: () => cloud, runtime };
}

test('a cloud judge that can say no is not asked about a Local question: the owner decides on a card', async (t) => {
  const b = await base(t, { shadow: false });
  const said = await b.judged('local');
  assert.equal(said.outcome, 'approval');
  assert.match(
    said.reason,
    /^A judge on Claude or another cloud was not asked\. The reason: you chose Local, or it is about a picture\. If you approve the action, what it holds leaves this computer\. You decide\./,
  );
  assert.equal(b.cloud(), 0);
});

test('the card says it in Italian too', async (t) => {
  const b = await base(t, { shadow: false, language: 'it' });
  assert.match(
    (await b.judged('local')).reason,
    /^Un giudice su Claude o un altro cloud non è stato consultato\. Il motivo: hai scelto Locale, o riguarda un'immagine\. Se approvi l'azione, quello che contiene esce da questo computer\. Decidi tu\./,
  );
});

test('one that only observes is left out, and nothing else changes', async (t) => {
  const b = await base(t, { shadow: true });
  assert.equal((await b.judged('local')).outcome, 'grant');
  assert.equal(b.cloud(), 0);
});

test("another judge's no still refuses, with no card in its place", async (t) => {
  const b = await base(t, { shadow: false, here: 'reject' });
  const said = await b.judged('local');
  assert.deepEqual([said.outcome, b.cloud()], ['reject', 0]);
});

/** Another base of the owner whose judge says no; `seen`: what it was asked. */
function otherBase(runtime: Runtime, mode: 'veto' | 'shadow') {
  const seen: string[] = [];
  const here = { baseId: 'N-0001', name: 'Here', self: true, main: true, online: true, status: 'enrolled' };
  const other = { ...here, baseId: 'N-0002', name: 'Other', self: false, main: false };
  runtime.bases = (async () => [here, other]) as unknown as Runtime['bases'];
  const verdict = async (_base: string, ask: { request: string }) => {
    seen.push(ask.request);
    return { vote: 'reject' as const, reason: 'no' };
  };
  runtime.usePeerSeats({ verdict }, () => ({ 'N-0002': mode }));
  return seen;
}

test("the judge on another of the owner's bases is not asked about a Local question: a card says so", async (t) => {
  const b = await base(t, { shadow: true });
  const seen = otherBase(b.runtime, 'veto');
  const said = await b.judged('local');
  assert.deepEqual([said.outcome, seen], ['approval', []]);
  assert.match(
    said.reason,
    /^A judge on another of your bases was not asked\. The reason: you chose Local, or it is about a picture\. If you approve the action, what it holds leaves this computer\. You decide\./,
  );
});

test('the card says that in Italian too, and names both judges when both are left out', async (t) => {
  const b = await base(t, { shadow: false, language: 'it' });
  const seen = otherBase(b.runtime, 'veto');
  const said = await b.judged('local');
  assert.match(
    said.reason,
    /^Un giudice su Claude .+ consultato\. Un giudice su un'altra tua base non è stato consultato\. Il motivo: hai scelto Locale, o riguarda un'immagine\. Se approvi l'azione, quello che contiene esce da questo computer\. Decidi tu\./,
  );
  assert.deepEqual([b.cloud(), seen], [0, []]);
});

test('one on another base that only observes is left out, and nothing else changes', async (t) => {
  const b = await base(t, { shadow: true });
  const seen = otherBase(b.runtime, 'shadow');
  assert.equal((await b.judged('local')).outcome, 'grant');
  assert.deepEqual(seen, []);
});

test("any other question is judged on the owner's other bases as before", async (t) => {
  const b = await base(t, { shadow: true });
  const seen = otherBase(b.runtime, 'veto');
  assert.equal((await b.judged()).outcome, 'reject');
  assert.deepEqual(seen, ['Write a note']);
});

for (const route of [undefined, 'claude-api'])
  test(`a question by ${route ?? "the base's own route"} is judged as before`, async (t) => {
    const b = await base(t, { shadow: false });
    assert.equal((await b.judged(route)).outcome, 'grant');
    assert.equal(b.cloud(), 1);
  });

const MAIL = { tool: 'gmail.send', args: { to: 'someone@example.invalid', subject: 'Zanzibar', body: 'Zanzibar' } };
const THERE = { tool: 'kaji.run', args: { base: 'N-0002', tool: 'reminders.list', args: {} } };
for (const [action, language, out, stays] of [
  [MAIL, undefined, /If you approve the action, what it holds leaves this computer\. You decide\./, /stays on/],
  [MAIL, 'it', /Se approvi l'azione, quello che contiene esce da questo computer\. Decidi tu\./, /resta su/],
  [THERE, undefined, /If you approve the action, what it holds leaves this computer\. You decide\./, /stays on/],
  [THERE, 'it', /Se approvi l'azione, quello che contiene esce da questo computer\. Decidi tu\./, /resta su/],
] as const)
  test(`the card of ${action.tool} says that approving sends it out${language ? ', in Italian' : ''}`, async (t) => {
    const b = await base(t, { shadow: false, ...(language ? { language } : {}) });
    const seen = otherBase(b.runtime, 'veto');
    const said = await b.judged('local', action);
    assert.equal(said.outcome, 'approval');
    assert.match(said.reason, out);
    assert.doesNotMatch(said.reason, stays);
    assert.deepEqual([b.cloud(), seen], [0, []]);
  });

test('the card of an action that stays here does not say that it leaves', async (t) => {
  const b = await base(t, { shadow: false });
  otherBase(b.runtime, 'veto');
  const said = await b.judged('local', { tool: 'memory.remember', args: { text: 'Zanzibar' } });
  assert.equal(said.outcome, 'approval');
  assert.match(said.reason, /The reason: you chose Local, or it is about a picture\. You decide\./);
});

test('starting a coding job gives its text to the model that writes the code, so its card says it too', () => {
  const judge = { shadow: false, start: () => assert.fail('asked') };
  for (const tool of ['coding.start_job', 'coding.followup_job'])
    assert.match(
      cloudJudges(
        undefined,
        [],
        [judge],
        { tool, effect: 'write-local', cloudAllowed: true, asLocal: true },
        () => 'en',
      ).leftOut!,
      /what it holds leaves this computer/,
    );
});
