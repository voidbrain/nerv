// F-185-T08: agents read and update their queue batch over MCP (stdio, newline-delimited JSON-RPC 2.0), through the
// same QueueStore and its checks as `nerv queue`. In-memory streams and an injected open-PR count: no test calls gh.
// Invented data only.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { PassThrough } from 'node:stream';
import { describe, it } from 'node:test';
import { serveQueueMcp, type QueueServerDeps } from '../src/mcp-queue-server.ts';
import { QueueStore } from '../src/queue-store.ts';

const at = new Date('2030-01-07T09:00:00Z');
const steps = ['alpha:F-001-T01', 'beta:F-002-T01'];

/** A server over in-memory streams: send lines, read every stdout line back. */
function start(over: Partial<QueueServerDeps> = {}) {
  const db = new DatabaseSync(':memory:');
  new QueueStore(db).freeze(1, steps, at);
  const input = new PassThrough();
  const output = new PassThrough();
  let opened = 0;
  let closed = 0;
  const lines: string[] = [];
  let buffer = '';
  output.setEncoding('utf8');
  output.on('data', (d: string) => {
    buffer += d;
    let i;
    while ((i = buffer.indexOf('\n')) >= 0) {
      lines.push(buffer.slice(0, i));
      buffer = buffer.slice(i + 1);
    }
  });
  const done = serveQueueMcp(input, output, {
    queue: 1,
    open: () => {
      opened++;
      return {
        queues: () => new QueueStore(db),
        close: () => {
          closed++;
        },
      };
    },
    check: () => {},
    openPrs: () => ({ open: 2 }),
    limit: 10,
    ...over,
  });
  const settle = () => new Promise((r) => setTimeout(r, 20));
  const send = async (m: unknown) => {
    input.write((typeof m === 'string' ? m : JSON.stringify(m)) + '\n');
    await settle();
  };
  const reply = (id: number) => lines.map((l) => JSON.parse(l)).find((m) => m.id === id);
  return { input, done, send, reply, lines, db, counts: () => ({ opened, closed }) };
}
const init = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } };
const call = (id: number, name: string, args: unknown) => ({
  jsonrpc: '2.0',
  id,
  method: 'tools/call',
  params: { name, arguments: args },
});

describe('F-185-T08 queue MCP server', () => {
  it('initializes, lists the tools with closed schemas and annotations, and answers ping', async () => {
    const s = start();
    await s.send(init);
    assert.equal(s.reply(1).result.serverInfo.name, 'nerv-queue');
    assert.deepEqual(s.reply(1).result.capabilities, { tools: {} });
    await s.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    await s.send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    const tools = s.reply(2).result.tools as {
      name: string;
      inputSchema: { additionalProperties: boolean; required?: string[] };
      annotations: Record<string, boolean>;
    }[];
    // F-185-T15 (deliberate): queue_report joins the two tools.
    assert.deepEqual(
      tools.map((t) => t.name),
      ['queue_batch', 'queue_progress', 'queue_report'],
    );
    assert.ok(tools.every((t) => t.inputSchema.additionalProperties === false));
    assert.equal(tools[0]!.annotations.readOnlyHint, true);
    assert.deepEqual(
      [tools[1]!.annotations.readOnlyHint, tools[1]!.annotations.destructiveHint, tools[1]!.annotations.idempotentHint],
      [false, false, true],
    );
    assert.deepEqual(tools[1]!.inputSchema.required, ['step', 'state']);
    await s.send({ jsonrpc: '2.0', id: 3, method: 'ping' });
    assert.deepEqual(s.reply(3).result, {});
    s.input.end();
    await s.done;
  });

  it('reads the batch and writes progress through the store, a store opened and closed per call', async () => {
    const s = start();
    await s.send(init);
    await s.send(call(2, 'queue_batch', {}));
    const batch = s.reply(2).result;
    assert.equal(batch.isError, undefined);
    assert.equal(batch.structuredContent.batch, 1);
    assert.equal(batch.structuredContent.prWait, null);
    assert.match(batch.content[0].text, /Q-01, batch 1: 2 steps/);
    // F-185-T09: the batch's brief follows, for an agent with no shell.
    assert.match(batch.content[1].text, /^Q-01, batch 1: read this brief before step 1\./);
    await s.send(call(3, 'queue_progress', { step: steps[0], state: 'done', pr: 12, note: 'merged in a train' }));
    assert.match(s.reply(3).result.content[0].text, /\[x\] alpha:F-001-T01 · #12 · merged in a train/);
    await s.send(call(4, 'queue_progress', { step: steps[1], state: 'skipped', note: 'waits on a design' }));
    assert.deepEqual(
      new QueueStore(s.db).current(1)!.steps.map((x) => [x.state, x.pr, x.note]),
      [
        ['done', 12, 'merged in a train'],
        ['skipped', null, 'waits on a design'],
      ],
    );
    assert.deepEqual(s.counts(), { opened: 3, closed: 3 });
    s.input.end();
    await s.done;
  });

  it("B-437-T01: a job's queue_progress reaches only its own step, not another step or the sweep", async () => {
    const s = start({ step: steps[0]! });
    // B-467-T06: a job reads the job's brief, not the one of an agent that makes its own branch and PR.
    await s.send(init);
    await s.send(call(9, 'queue_batch', {}));
    const brief = s.reply(9).result.content[1].text;
    assert.match(brief, /coding\/<job>/);
    assert.match(brief, /^Your step: alpha:F-001-T01\.\n/);
    assert.doesNotMatch(brief, /queue\/q1-b1/);
    await s.send(call(2, 'queue_progress', { step: steps[1], state: 'done', pr: 5 }));
    assert.equal(s.reply(2).result.isError, true);
    assert.match(s.reply(2).result.content[0].text, /only your own step alpha:F-001-T01/);
    await s.send(call(3, 'queue_progress', { step: 'sweep', state: 'done', note: '#5' }));
    assert.equal(s.reply(3).result.isError, true);
    assert.deepEqual(
      new QueueStore(s.db).current(1)!.steps.map((x) => x.state),
      ['open', 'open'],
    );
    await s.send(call(4, 'queue_progress', { step: steps[0], state: 'done', pr: 7 }));
    assert.equal(s.reply(4).result.isError, undefined);
    assert.deepEqual(
      new QueueStore(s.db).current(1)!.steps.map((x) => [x.state, x.pr]),
      [
        ['done', 7],
        ['open', null],
      ],
    );
    s.input.end();
    await s.done;
  });

  it('names the open-PR wait, and a count that fails as why', async () => {
    const s = start({ openPrs: () => ({ open: null, why: 'gh failed: offline' }) });
    await s.send(init);
    await s.send(call(2, 'queue_batch', {}));
    assert.match(s.reply(2).result.content[0].text, /cannot be counted \(gh failed: offline\)/);
    assert.equal(s.reply(2).result.structuredContent.prWait.why, 'gh failed: offline');
    s.input.end();
    await s.done;
  });

  it('F-185-T15: the closing sweep through queue_progress step "sweep", the report through queue_report', async () => {
    const s = start();
    await s.send(init);
    const report = 'Landed: #12\nFailed: none\nWaiting on the owner: none\nNext batch: the rest';
    // Before the steps are settled both are refused with the store's reason.
    await s.send(call(2, 'queue_progress', { step: 'sweep', state: 'done', note: '#20' }));
    assert.equal(s.reply(2).result.isError, true);
    assert.match(s.reply(2).result.content[0].text, /the sweep comes after the batch's steps: 2 are open/);
    await s.send(call(3, 'queue_report', { text: report }));
    assert.match(s.reply(3).result.content[0].text, /the report comes after the batch's steps: 2 are open/);
    await s.send(call(4, 'queue_progress', { step: steps[0], state: 'done', pr: 12 }));
    await s.send(call(5, 'queue_progress', { step: steps[1], state: 'skipped', note: 'waits on a design' }));
    const refusals: [string, unknown, RegExp][] = [
      ['queue_progress', { step: 'sweep', state: 'done' }, /a done sweep names its PRs/],
      ['queue_progress', { step: 'sweep', state: 'skipped' }, /a skipped sweep says why/],
      ['queue_progress', { step: 'sweep', state: 'done', note: '#20', pr: 20 }, /a sweep takes no pr/],
      ['queue_progress', { step: 'sweep', state: 'later', note: '#20' }, /a sweep is open, done or skipped/],
      ['queue_report', {}, /A report is 1 to 8000 characters/],
      ['queue_report', { text: '' }, /A report is 1 to 8000 characters/],
      ['queue_report', { text: 'x'.repeat(8001) }, /A report is 1 to 8000 characters/],
      ['queue_report', { text: 42 }, /A report is 1 to 8000 characters/],
      ['queue_report', { text: 'Landed: #12' }, /missing Failed, Waiting on the owner, Next batch/],
      ['queue_report', { text: report, queue: 2 }, /queue is not an argument of queue_report/],
      // F-185-T17: the hours done and the context, checked by the store.
      ['queue_report', { text: report, contextOut: true }, /contextOut goes with hours/],
      ['queue_report', { text: report, hours: 0 }, /hours done are a number above 0, up to 24/],
      ['queue_report', { text: report, hours: '3' }, /hours done are a number above 0, up to 24/],
      ['queue_report', { text: report, hours: 3, contextOut: 'yes' }, /context ran out is true or false/],
    ];
    let id = 10;
    for (const [tool, args, why] of refusals) {
      await s.send(call(id, tool, args));
      assert.equal(s.reply(id).result.isError, true, JSON.stringify(args));
      assert.match(s.reply(id).result.content[0].text, why);
      id++;
    }
    assert.equal(new QueueStore(s.db).closing(1)?.sweep ?? 'open', 'open');
    await s.send(call(30, 'queue_progress', { step: 'sweep', state: 'done', note: '#20' }));
    assert.equal(s.reply(30).result.isError, undefined);
    assert.match(s.reply(30).result.content[0].text, /Closing sweep: done · #20/);
    await s.send(call(31, 'queue_report', { text: report }));
    assert.match(s.reply(31).result.content[0].text, /Report: Landed: #12/);
    assert.equal(s.reply(31).result.structuredContent.closing.report, report);
    const closing = new QueueStore(s.db).closing(1)!;
    assert.deepEqual([closing.sweep, closing.note, closing.report], ['done', '#20', report]);
    await s.send(call(32, 'queue_report', { text: report, hours: 3.5, contextOut: true }));
    assert.deepEqual(new QueueStore(s.db).effort(1, 1), { hours: 3.5, contextOut: true });
    s.input.end();
    await s.done;
  });

  it('refuses bad input with the reason as a tool error, never a stack trace', async () => {
    const s = start();
    await s.send(init);
    const refusals: [unknown, RegExp][] = [
      [{ step: 'alpha:F-009-T01', state: 'done' }, /not in Q-01's batch/],
      [{ step: steps[0], state: 'skipped' }, /a skipped step says why/],
      [{ step: steps[0], state: 'done', note: 'n'.repeat(501) }, /note/],
      [{ step: steps[0], state: 'done', note: 'one\n2. [x] forged' }, /one line/],
      [{ step: steps[0], state: 'done', pr: 0 }, /pr is a whole number from 1 to 10000000/],
      [{ step: steps[0], state: 'done', pr: 1e300 }, /pr is a whole number from 1 to 10000000/],
      [{ step: steps[0], state: 'later' }, /state is open, done or skipped/],
      [{ step: 'x'.repeat(202), state: 'done' }, /step is a step reference/],
      [{ step: steps[0], state: 'done', queue: 2 }, /queue is not an argument/],
      [{ state: 'done' }, /step is a step reference/],
      ['not an object', /arguments are an object/],
    ];
    let id = 10;
    for (const [args, why] of refusals) {
      await s.send(call(id, 'queue_progress', args));
      const r = s.reply(id).result;
      assert.equal(r.isError, true, JSON.stringify(args));
      assert.match(r.content[0].text, why);
      assert.doesNotMatch(r.content[0].text, /\n\s+at /);
      id++;
    }
    await s.send(call(id, 'queue_batch', { extra: true }));
    assert.match(s.reply(id).result.content[0].text, /extra is not an argument/);
    await s.send(call(id + 1, 'queue_freeze', {}));
    assert.match(s.reply(id + 1).result.content[0].text, /No tool queue_freeze/);
    assert.ok(new QueueStore(s.db).current(1)!.steps.every((x) => x.state === 'open'));
    s.input.end();
    await s.done;
  });

  it('answers the protocol: a call before initialize, an unknown method, a batch, garbage; silent on notifications', async () => {
    const s = start();
    await s.send(call(1, 'queue_batch', {}));
    assert.equal(s.reply(1).error.code, -32600);
    assert.match(s.reply(1).error.message, /initialize/);
    await s.send({ ...init, id: 2 });
    await s.send({ jsonrpc: '2.0', id: 3, method: 'resources/list' });
    assert.equal(s.reply(3).error.code, -32601);
    const before = s.lines.length;
    await s.send([{ jsonrpc: '2.0', id: 4, method: 'ping' }]);
    await s.send('{not json');
    assert.deepEqual(
      s.lines.slice(before).map((l) => JSON.parse(l).error.code),
      [-32600, -32600],
    );
    const quiet = s.lines.length;
    await s.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    await s.send({ jsonrpc: '2.0', method: 'notifications/anything' });
    assert.equal(s.lines.length, quiet);
    for (const l of s.lines) assert.equal(JSON.parse(l).jsonrpc, '2.0');
    s.input.end();
    await s.done;
  });

  it('closes the connection on a line over 1 MiB', async () => {
    const s = start();
    await s.send(init);
    s.input.write('x'.repeat(1024 * 1024 + 1));
    await s.done;
    assert.equal(s.lines.length, 1);
  });

  it('runs the lifecycle checks on initialize and on every call: a refusal names why and writes nothing', async () => {
    let refuse = false;
    const s = start({
      check: () => {
        if (refuse) throw new Error('Lifecycle operation is unresolved; inspect its receipt before startup.');
      },
    });
    await s.send(init);
    refuse = true;
    await s.send(call(2, 'queue_progress', { step: steps[0], state: 'done' }));
    assert.equal(s.reply(2).result.isError, true);
    assert.match(s.reply(2).result.content[0].text, /Lifecycle operation is unresolved/);
    assert.equal(s.counts().opened, 0);
    s.input.end();
    await s.done;
    const refused = start({
      check: () => {
        throw new Error('A coordinator promotion is in progress.');
      },
    });
    await refused.send(init);
    assert.match(refused.reply(1).error.message, /promotion is in progress/);
    await refused.done;
  });
});
