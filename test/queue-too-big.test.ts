// F-185-T79: a job says that its step is too big as a mark of its own; the keeper finds the step, a job of the queues
// splits it, and the second time is said. Invented data, the real store, MCP server and keepers.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { PassThrough } from 'node:stream';
import { describe, it } from 'node:test';
import { batchBrief, jobBrief } from '../src/batch-brief.ts';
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

  it('a closing sweep with the mark is refused: it has no step to split', async () => {
    const said = await report(queue(), { state: 'skipped', note: 'The list is long.', tooBig: true }, 'sweep');
    assert.deepEqual([said.refused, /tooBig/.test(said.text)], [true, true]);
  });

  it('keeps the hours the step had when it was set aside, so one split before the first look is no finding', async () => {
    const db = queue();
    new QueueStore(db).seeOpen([node()]);
    await setAside(db);
    assert.deepEqual(found(db, graph(node({ agentHours: 1 }))).found, []);
    assert.equal(found(db).found.length, 1);
  });

  it('keeps the hours left of a step as the index gives it, with its category and its planned hours', async () => {
    const real = (remainingHours: number) => node({ category: 'code', remainingHours, agentHours: 5 });
    const db = queue();
    new QueueStore(db).seeOpen([real(3)]);
    await setAside(db);
    assert.deepEqual(found(db, graph(real(1))).found, []);
    assert.equal(found(db, graph(real(3))).found.length, 1);
  });

  it('asks for the mark only when the words are about the step: a file may be too large', async () => {
    for (const note of [
      'The fixture file is too large for the repository.',
      'Skipped: one picture is too big to commit.',
    ])
      assert.equal((await report(queue(), { state: 'skipped', note })).refused, false, note);
    for (const note of ['It is too large.', 'This step is too big, split it.', 'Read it: too large for a single job.'])
      assert.equal((await report(queue(), { state: 'skipped', note })).refused, true, note);
  });

  it('is said with the command line too: the mark, and no words alone', async () => {
    const home = mkdtempSync(join(tmpdir(), 'nerv-too-big-'));
    const cli = (...a: string[]) => {
      const env = { ...process.env, NERV_HOME: home, NERV_PORT: '9' };
      return spawnSync(process.execPath, ['src/cli.ts', 'queue', '1', ...a], { env, encoding: 'utf8' });
    };
    const marks = () => {
      const db = new DatabaseSync(join(home, 'nerv.sqlite'));
      try {
        return found(db).found.map((f) => f.what);
      } finally {
        db.close();
      }
    };
    try {
      assert.equal(cli('freeze', STEP).status, 0);
      const words = cli('skip', STEP, '--note', 'Too big for one job: split it first.');
      assert.notEqual(words.status, 0);
      assert.match(words.stderr, /--too-big/);
      assert.deepEqual(marks(), []);
      const marked = cli('skip', STEP, '--too-big', '--note', 'It touches the store and two tools.');
      assert.equal(marked.status, 0, marked.stderr);
      assert.match(marks().join(), /It touches the store and two tools\./);
      for (const wrong of [
        ['done', STEP, '--too-big'],
        ['sweep', 'skip', '--too-big', '--note', 'Long.'],
      ])
        assert.notEqual(cli(...wrong).status, 0, wrong.join(' '));
      assert.equal(cli('open', STEP).status, 0);
      assert.deepEqual(marks(), []);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('each brief says how: the command line, and the last message of a job without the tool', () => {
    const batch = { queue: 1, batch: 1, steps: [] };
    assert.match(batchBrief(batch), /--too-big/);
    assert.match(jobBrief(batch), /NERV-TOO-BIG WHY/);
    assert.doesNotMatch(jobBrief(batch), /--too-big/);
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
