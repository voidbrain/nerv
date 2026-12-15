// F-193-T02 (docs/decisions/specialist-orchestration.md §4–§5): the orchestration tables, the piece states and their
// allowed moves, handoffs written before a piece advances, restart recovery after a crash mid-run, and the additive
// migration of today's database. Temp databases only; invented plans.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { ORCHESTRATION_SCHEMA, OrchestrationStore } from '../src/orchestration-store.ts';
import { Store } from '../src/store.ts';

const piece = (id: string, dependsOn: string[] = []) => ({ id, goal: `Do ${id}`, dependsOn, items: [], domain: 'fpv' });
const coderHandoff = { from: 'coder', to: 'reviewer', summary: 'Changed one file.' } as const;
const verdict = (v: 'approve' | 'request_changes') =>
  ({ from: 'reviewer', to: 'coder', verdict: v, summary: v === 'approve' ? 'Looks right.' : 'Fix the name.' }) as const;

function fresh() {
  const db = new DatabaseSync(':memory:');
  db.exec(ORCHESTRATION_SCHEMA);
  return { db, store: new OrchestrationStore(db) };
}
const status = (store: OrchestrationStore, run: string) =>
  Object.fromEntries(store.run(run)!.chunks.map((c) => [c.chunkId, c.status]));

test('F-193-T02: a run is created from a validated plan, its pieces pending; an invalid plan creates nothing', () => {
  const { db, store } = fresh();
  const run = store.createRun({ sortieId: 's1', plan: { pieces: [piece('a'), piece('b', ['a'])] } });
  const got = store.run(run)!;
  assert.equal(got.status, 'planned');
  assert.equal(got.sortieId, 's1');
  assert.deepEqual(got.limits, { maxChunksPerRun: 8, maxDependencyDepth: 4, maxReviewRounds: 3 });
  assert.deepEqual(
    got.chunks.map((c) => [c.chunkId, c.status, c.dependsOn, c.round]),
    [
      ['a', 'pending', [], 0],
      ['b', 'pending', ['a'], 0],
    ],
  );
  assert.throws(() => store.createRun({ sortieId: 's1', plan: { pieces: [piece('a', ['a'])] } }), /invalid_plan_dag/);
  assert.throws(
    () => store.createRun({ sortieId: 's1', plan: { pieces: [piece('a')] }, limits: { maxReviewRounds: 6 } }),
    /maxReviewRounds is a whole number from 1 to 5/,
  );
  assert.equal((db.prepare('SELECT count(*) AS n FROM orchestration_runs').get() as { n: number }).n, 1);
});

test('F-193-T02: only the decision moves are allowed; a coder hands off before review; a verdict before it ends', () => {
  const { store } = fresh();
  const run = store.createRun({ sortieId: 's1', plan: { pieces: [piece('a'), piece('b', ['a'])] } });
  assert.throws(() => store.move(run, 'a', 'coding'), /a: pending → coding is not an allowed move/);
  assert.throws(() => store.move(run, 'b', 'queued'), /b waits for a/, 'queued only once every dependency is approved');
  store.move(run, 'a', 'queued');
  store.move(run, 'a', 'coding');
  assert.throws(() => store.move(run, 'a', 'reviewing'), /a: reviewing needs the coder's handoff to the reviewer/);
  store.move(run, 'a', 'reviewing', { handoff: coderHandoff });
  assert.throws(() => store.move(run, 'a', 'approved'), /a: approved needs the reviewer's approve verdict/);
  store.move(run, 'a', 'approved', { handoff: verdict('approve') });
  assert.throws(() => store.move(run, 'a', 'queued'), /a: approved → queued is not an allowed move/);
  store.move(run, 'b', 'queued');
  assert.deepEqual(
    store.handoffs(run, 'a').map((h) => [h.seq, h.from, h.to, h.verdict]),
    [
      [1, 'coder', 'reviewer', null],
      [2, 'reviewer', 'coder', 'approve'],
    ],
  );
  assert.throws(() => store.move(run, 'z', 'queued'), /No piece z in run/);
});

test('F-193-T02: review rounds are bounded; a blocked or failed piece cancels its pending dependents', () => {
  const { store } = fresh();
  const run = store.createRun({
    sortieId: 's1',
    plan: { pieces: [piece('a'), piece('b', ['a']), piece('c', ['b']), piece('d')] },
    limits: { maxReviewRounds: 1 },
  });
  store.move(run, 'a', 'queued');
  store.move(run, 'a', 'coding');
  store.move(run, 'a', 'reviewing', { handoff: coderHandoff });
  store.move(run, 'a', 'refining', { handoff: verdict('request_changes') });
  assert.equal(store.run(run)!.chunks[0]!.round, 1);
  store.move(run, 'a', 'reviewing', { handoff: coderHandoff });
  assert.throws(
    () => store.move(run, 'a', 'refining', { handoff: verdict('request_changes') }),
    /a: review round 1 of 1 used: block it \(review_budget_exhausted\)/,
  );
  assert.throws(() => store.move(run, 'a', 'blocked'), /a: blocked needs a reason/);
  store.move(run, 'a', 'blocked', { reason: 'review_budget_exhausted' });
  assert.deepEqual(status(store, run), { a: 'blocked', b: 'cancelled', c: 'cancelled', d: 'pending' });
  assert.equal(store.run(run)!.chunks[1]!.reason, 'upstream_failed');
});

test('F-193-T02: run states move only as the decision says; completed only when every piece is approved', () => {
  const { store } = fresh();
  const run = store.createRun({ sortieId: 's1', plan: { pieces: [piece('a')] } });
  assert.throws(() => store.setRunStatus(run, 'completed'), /planned → completed is not an allowed move/);
  store.setRunStatus(run, 'running');
  assert.throws(() => store.setRunStatus(run, 'completed'), /a is pending, not approved/);
  store.move(run, 'a', 'queued');
  store.move(run, 'a', 'coding');
  store.move(run, 'a', 'reviewing', { handoff: coderHandoff });
  store.move(run, 'a', 'approved', { handoff: verdict('approve') });
  store.setRunStatus(run, 'completed');
  assert.throws(() => store.setRunStatus(run, 'running'), /completed → running is not an allowed move/);
});

test('F-193-T02: handoffs are append-only and bounded', () => {
  const { db, store } = fresh();
  const run = store.createRun({ sortieId: 's1', plan: { pieces: [piece('a')] } });
  store.move(run, 'a', 'queued');
  store.move(run, 'a', 'coding');
  assert.throws(
    () => store.move(run, 'a', 'reviewing', { handoff: { ...coderHandoff, summary: 'x'.repeat(65_537) } }),
    /summary is at most 65536 bytes/,
  );
  assert.equal(status(store, run).a, 'coding', 'a refused handoff does not advance the piece');
  store.move(run, 'a', 'reviewing', { handoff: { ...coderHandoff, artifactRefs: ['diff:1'] } });
  assert.deepEqual(store.handoffs(run, 'a')[0]!.artifactRefs, ['diff:1']);
  assert.throws(() => db.exec("UPDATE orchestration_handoffs SET summary='x'"), /handoffs are append-only/);
  assert.throws(() => db.exec('DELETE FROM orchestration_handoffs'), /handoffs are append-only/);
});

// A writer that dies mid-run (SIGKILL: no close, no cleanup) after committing each move; recovery then runs on a fresh
// connection, as at the service's next start.
test('F-193-T02: restart recovery after a crash mid-run never replays an effect', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nerv-orchestration-'));
  const path = join(dir, 'nerv.sqlite');
  const module = pathToFileURL(join(process.cwd(), 'src/orchestration-store.ts')).href;
  const script = `
    import { DatabaseSync } from 'node:sqlite';
    import { ORCHESTRATION_SCHEMA, OrchestrationStore } from ${JSON.stringify(module)};
    const db = new DatabaseSync(process.argv[1]);
    db.exec('PRAGMA journal_mode=WAL');
    db.exec(ORCHESTRATION_SCHEMA);
    const s = new OrchestrationStore(db);
    const p = (id, dependsOn = []) => ({ id, goal: 'Do ' + id, dependsOn, items: [], domain: 'fpv' });
    const run = s.createRun({ id: 'r1', sortieId: 's1', plan: { pieces: [p('a'), p('b'), p('c'), p('d'), p('e', ['b']), p('f')] } });
    s.setRunStatus(run, 'running');
    for (const id of ['a', 'b', 'c', 'd', 'f']) { s.move(run, id, 'queued'); s.move(run, id, 'coding'); }
    const coder = { from: 'coder', to: 'reviewer', summary: 'Changed it.' };
    s.move(run, 'a', 'reviewing', { handoff: coder });
    s.move(run, 'a', 'approved', { handoff: { from: 'reviewer', to: 'coder', verdict: 'approve', summary: 'ok' } });
    s.mutationStarted(run, 'b');
    s.move(run, 'c', 'reviewing', { handoff: { ...coder, summary: 'The diff to review.' } });
    s.move(run, 'd', 'reviewing', { handoff: coder });
    s.move(run, 'd', 'refining', { handoff: { from: 'reviewer', to: 'coder', verdict: 'request_changes', summary: 'Rename.' } });
    process.kill(process.pid, 'SIGKILL');
  `;
  try {
    const crashed = spawnSync(process.execPath, ['--input-type=module', '-e', script, path], { encoding: 'utf8' });
    assert.equal(crashed.signal, 'SIGKILL', crashed.stderr);
    const db = new DatabaseSync(path);
    const store = new OrchestrationStore(db);
    const before = store.handoffs('r1', 'c').length;
    const out = store.recover();
    // Terminal pieces stay; a review re-runs from the saved coder handoff; a piece whose mutating call had started is
    // blocked; one stopped before any mutation is queued again; a blocked piece's pending dependent is cancelled.
    assert.deepEqual(status(store, 'r1'), {
      a: 'approved',
      b: 'blocked',
      c: 'reviewing',
      d: 'queued',
      e: 'cancelled',
      f: 'queued',
    });
    assert.equal(store.run('r1')!.chunks.find((c) => c.chunkId === 'b')!.reason, 'interrupted_during_mutation');
    assert.deepEqual(
      out.reviews.map((r) => [r.chunkId, r.handoff.from, r.handoff.summary]),
      [['c', 'coder', 'The diff to review.']],
    );
    assert.deepEqual(out.queued.map((r) => r.chunkId).sort(), ['d', 'f']);
    assert.deepEqual(
      out.blocked.map((r) => r.chunkId),
      ['b'],
    );
    assert.equal(store.run('r1')!.chunks.find((c) => c.chunkId === 'd')!.round, 1, 'the round is kept');
    assert.equal(store.handoffs('r1', 'c').length, before, 'a review to re-run writes nothing yet');
    assert.match(store.handoffs('r1', 'b').at(-1)!.summary, /restart: a mutating call had started/);
    // Recovery twice changes nothing more: it never replays.
    const again = store.recover();
    assert.deepEqual([again.queued, again.blocked], [[], []]);
    assert.deepEqual(
      again.reviews.map((r) => r.chunkId),
      ['c'],
    );
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// Today's database (main before F-193-T02) is the Store's schema without the three tables: opening it adds them and
// changes no other table, row or the schema version.
test('F-193-T02: the migration adds the three tables to an existing database and leaves every row as it was', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nerv-orchestration-migrate-'));
  const path = join(dir, 'nerv.sqlite');
  try {
    let store = new Store(path);
    store.close();
    const old = new DatabaseSync(path);
    old.exec('DROP TABLE orchestration_handoffs; DROP TABLE orchestration_chunks; DROP TABLE orchestration_runs;');
    old
      .prepare(
        "INSERT INTO sorties(id,source,title,trust,status,created) VALUES('s-old','owner','Old sortie','trusted','done','2026-12-01T00:00:00.000Z')",
      )
      .run();
    old
      .prepare(
        "INSERT INTO reminders(id,title,due,created) VALUES('r-old','Water the basil','2026-12-02T08:00:00.000Z','2026-12-01T00:00:00.000Z')",
      )
      .run();
    // As the reminders store writes it (the Store's own back-fill would add it otherwise).
    old.prepare("INSERT INTO reminder_times(reminder_id,kind) VALUES('r-old','at')").run();
    const snapshot = (db: DatabaseSync) => {
      const tables = (
        db
          .prepare(
            "SELECT name,sql FROM sqlite_master WHERE type='table' AND name NOT LIKE 'orchestration_%' AND name NOT LIKE 'sqlite_%' ORDER BY name",
          )
          .all() as { name: string; sql: string }[]
      ).filter((t) => !t.sql.startsWith('CREATE VIRTUAL'));
      return {
        version: (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version,
        schema: tables.map((t) => t.sql),
        rows: Object.fromEntries(
          tables.map((t) => [
            t.name,
            db
              .prepare(`SELECT * FROM "${t.name}"`)
              .all()
              .map((r) => JSON.stringify(r))
              .sort(),
          ]),
        ),
      };
    };
    const before = snapshot(old);
    old.close();
    store = new Store(path);
    assert.deepEqual(store.orchestration.recover(), { reviews: [], queued: [], blocked: [] });
    store.close();
    const after = new DatabaseSync(path);
    assert.deepEqual(
      (
        after
          .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'orchestration_%' ORDER BY name")
          .all() as { name: string }[]
      ).map((t) => t.name),
      ['orchestration_chunks', 'orchestration_handoffs', 'orchestration_runs'],
    );
    const now = snapshot(after);
    assert.equal(now.version, before.version, 'additive: the schema version is unchanged');
    assert.deepEqual(now.schema, before.schema);
    assert.deepEqual(now.rows, before.rows);
    after.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
