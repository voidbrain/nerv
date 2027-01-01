// F-185-T79: a job says that its step is too big as a mark of its own; the keeper finds the step, a job of the queues
// splits it, and the second time is said. Invented data, the real store, MCP server and keepers.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { PassThrough } from 'node:stream';
import { describe, it } from 'node:test';
import type { LiveIndexGraphView, WorkGraphNode } from '../src/live-index.ts';
import { plainFinding } from '../src/keeper-day.ts';
import { ROUTES } from '../src/keeper-routes.ts';
import { serveQueueMcp } from '../src/mcp-queue-server.ts';
import { QueueStore } from '../src/queue-store.ts';
import { tooBigReading } from '../src/queue-too-big.ts';
import { keeperWorld, NIGHT } from './fixtures/keeper-round.ts';

const STEP = 'alpha:F-001-T01';
const AT = new Date('2030-01-07T09:00:00Z');
const LATER = new Date('2030-01-07T10:00:00Z');
const node = (over: Record<string, unknown> = {}): WorkGraphNode =>
  ({
    id: STEP,
    repo: 'alpha',
    kind: 'step',
    title: 'Mend the invented lamp. All of it',
    state: 'available',
    status: 'planned',
    claim: null,
    prs: [],
    block: null,
    agentHours: 3,
    ...over,
  }) as unknown as WorkGraphNode;
const graph = (...nodes: WorkGraphNode[]) =>
  ({ state: 'ready', unknown: [], graph: { nodes } }) as unknown as LiveIndexGraphView;

/** One call of the job's own tool; what it answers. */
async function report(db: DatabaseSync, args: Record<string, unknown>, step = STEP) {
  const input = new PassThrough();
  const output = new PassThrough();
  let text = '';
  output.setEncoding('utf8').on('data', (d: string) => (text += d));
  const done = serveQueueMcp(input, output, {
    queue: 1,
    step,
    open: () => ({ queues: () => new QueueStore(db), close: () => {} }),
    check: () => {},
    openPrs: () => ({ open: 0 }),
  });
  const line = (m: object) => input.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
  line({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } });
  line({ id: 2, method: 'tools/call', params: { name: 'queue_progress', arguments: { step, ...args } } });
  input.end();
  await done;
  const answer = text
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l) as { id: number; result: { isError?: boolean; content: { text: string }[] } })
    .find((m) => m.id === 2)!.result;
  return { refused: !!answer.isError, text: answer.content[0]!.text };
}
function queue(step = STEP) {
  const db = new DatabaseSync(':memory:');
  new QueueStore(db).freeze(1, [step], AT);
  return db;
}
const setAside = (db: DatabaseSync, note = 'It touches the store, the page and two tools.') =>
  report(db, { state: 'skipped', note, tooBig: true });
const found = (db: DatabaseSync, view = graph(node()), queued = new Set<string>()) => {
  const r = tooBigReading(db, view, 'alpha', LATER, queued);
  assert.ok('found' in r, JSON.stringify(r));
  return r;
};

describe('F-185-T79: a step too big for one job', () => {
  it('is set aside with a mark, and is a finding of its project with what the job said', async () => {
    const db = queue();
    assert.equal((await setAside(db)).refused, false);
    const [f, ...more] = found(db).found;
    assert.equal(more.length, 0);
    assert.equal(f!.subject, STEP);
    assert.match(f!.what, /^A step is too big for one job: "Mend the invented lamp, All of it" \(alpha:F-001-T01\)\./);
    assert.match(f!.what, /It touches the store, the page and two tools\./);
    assert.deepEqual(found(db, graph(node({ id: 'beta:F-001-T01', repo: 'beta' }))).found, []);
  });

  it('is not said in words alone: the job is told of the mark', async () => {
    const db = queue();
    const said = await report(db, { state: 'skipped', note: 'Too big for one job: split it first.' });
    assert.deepEqual([said.refused, /tooBig/.test(said.text)], [true, true]);
    assert.deepEqual(found(db).found, []);
  });

  it('takes the mark only with a skip, and never from a repair', async () => {
    assert.equal((await report(queue(), { state: 'done', tooBig: true })).refused, true);
    assert.equal((await report(queue(), { state: 'skipped', note: 'Large.', tooBig: 'yes' })).refused, true);
    const repair = 'alpha:K-001-T01';
    const args = { state: 'skipped', note: 'Large.', tooBig: true };
    assert.equal((await report(queue(repair), args, repair)).refused, true);
  });

  it('a mark taken back is no finding', async () => {
    const db = queue();
    await setAside(db);
    await report(db, { state: 'open' });
    assert.deepEqual(found(db).found, []);
  });

  it('is gone once the step has fewer hours, at most three, or is built; not because its words moved', async () => {
    const db = queue();
    await setAside(db);
    assert.equal(found(db).found.length, 1);
    assert.equal(found(db, graph(node({ title: 'Another title' }))).found.length, 1);
    assert.deepEqual(found(db, graph(node({ agentHours: 1 }))).found, []);
    assert.deepEqual(found(db, graph(node({ status: 'implemented' }))).found, []);
    assert.deepEqual(found(db, graph(node({ state: 'done', status: 'closed' }))).found, []);
    const big = queue();
    await setAside(big);
    assert.equal(found(big, graph(node({ agentHours: 8 }))).found.length, 1);
    assert.equal(found(big, graph(node({ agentHours: 5 }))).found.length, 1);
    assert.deepEqual(found(big, graph(node({ agentHours: 2 }))).found, []);
  });

  it('counts the hours as the queues do: those left come before those planned', async () => {
    const db = queue();
    await setAside(db);
    assert.equal(found(db, graph(node({ agentHours: 5, remainingHours: 5 }))).found.length, 1);
    assert.deepEqual(found(db, graph(node({ agentHours: 5, remainingHours: 2 }))).found, []);
  });

  it('a closing sweep may say "too large" in its note: it has no such mark', async () => {
    const said = await report(queue(), { state: 'skipped', note: 'The list is too large.' }, 'sweep');
    assert.doesNotMatch(said.text, /tooBig/);
  });

  it('is held while somebody works on it', async () => {
    const db = queue();
    await setAside(db);
    const r = found(db, graph(node({ prs: [{ number: 7, state: 'open' }] })));
    assert.deepEqual([r.found, r.held], [[], [STEP]]);
  });

  it('says it the second time; the same batch counts once', async () => {
    const db = queue();
    await setAside(db);
    await setAside(db, 'It is large.');
    assert.match(found(db).found[0]!.what, /^A step is too big for one job: /);
    new QueueStore(db).freeze(2, [STEP], LATER);
    new QueueStore(db).progress(2, STEP, { state: 'skipped', note: 'Still large.', tooBig: true }, LATER);
    const { what } = found(db).found[0]!;
    assert.match(what, /^A step is too big for one job, 2 times now: /);
    assert.equal(
      plainFinding(what, 'it'),
      'Un passo è troppo grande per un solo lavoro, già 2 volte: "Mend the invented lamp, All of it". Still large.',
    );
  });

  it('a graph that was not read says nothing', () => {
    const view = { state: 'failed', reason: 'No answer.' } as unknown as LiveIndexGraphView;
    assert.ok('unread' in tooBigReading(queue(), view, 'alpha', LATER, new Set()));
  });

  it('becomes a job of the queues that only splits it', async () => {
    const s = keeperWorld();
    const what = 'A step is too big for one job: "Mend the lamp" (alpha:F-001-T01). It is large.';
    s.look('alpha', 'too-big', [{ subject: STEP, what, clears: 'It is split.' }]);
    await s.tick(NIGHT);
    const note = s.round.repairs.note(s.offered()[0]!.id)!;
    assert.match(note, /alpha:F-001-T01/);
    for (const said of [/at most 3 agent hours/, /failing test/, /last part/, /depends on/, /build none of it/i])
      assert.match(note, said);
    assert.equal(ROUTES['too-big'].each, true);
  });
});
