// F-169-T04: an owner note becomes evidence in its step's record: the owner's words and the date go into the step's
// task file in its own repository, through one PR per repository behind the Orange card; a committed note leaves the
// NERV draft. Unit tests for the evidence line and the request check, and the join across HTTP, the gate, git and the
// notes in SQLite, with a fake solution. Neutral invented data.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { noteEvidence, parseNotesPrRequest } from '../src/step-notes.ts';
import { proposeNotesFromOrigin } from '../src/solution-order-job.ts';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';
import type { OwnerAction } from '../src/runtime-api.ts';
import { makeFakeSolution, remoteHasBranch, writeSolutionHome } from './fixtures/solution-order.ts';

const TASK = JSON.stringify({ id: 'F-001-T01', status: 'planned', acceptance: ['Paint the shed'] }, null, 2) + '\n';

describe('F-169-T04 the evidence line', () => {
  it("appends the owner's words with the note's date to the step's acceptance, once", () => {
    const out = noteEvidence(TASK, { text: 'Use the green paint', updated: '2026-12-05T10:42:00.000Z' });
    assert.deepEqual(JSON.parse(out).acceptance, [
      'Paint the shed',
      'Owner 2026-12-05, note in the NERV Workshop: "Use the green paint"',
    ]);
    assert.ok(out.endsWith('}\n'));
    assert.equal(noteEvidence(out, { text: 'Use the green paint', updated: '2026-12-05T11:00:00.000Z' }), out);
  });

  it('starts an acceptance list when the step has none, and refuses a file that is not a step', () => {
    const bare = JSON.stringify({ id: 'F-001-T02' }) + '\n';
    assert.deepEqual(JSON.parse(noteEvidence(bare, { text: 'x', updated: '2026-12-05T00:00:00Z' })).acceptance, [
      'Owner 2026-12-05, note in the NERV Workshop: "x"',
    ]);
    assert.throws(() => noteEvidence('[]', { text: 'x', updated: '2026-12-05T00:00:00Z' }), /not a step/);
    assert.throws(
      () => noteEvidence(JSON.stringify({ id: 'F-001-T01', acceptance: 'no' }), { text: 'x', updated: '2026-12-05' }),
      /not a step/,
    );
  });
});

describe('F-169-T04 a notes PR request is checked', () => {
  const note = { ref: 'alpha:F-001-T01', text: 'Use the green paint', updated: '2026-12-05T10:42:00.000Z' };
  it('takes 1 to 50 step notes with their text and date', () => {
    assert.deepEqual(parseNotesPrRequest({ notes: [note] }), { notes: [note] });
  });
  it('refuses a record ref, empty or long text, a bad date, a repeated ref, no notes, too many and unknown keys', () => {
    for (const bad of [
      { notes: [{ ...note, ref: 'alpha:F-001' }] },
      { notes: [{ ...note, text: ' ' }] },
      { notes: [{ ...note, text: 'x'.repeat(2001) }] },
      { notes: [{ ...note, updated: 'yesterday' }] },
      { notes: [note, note] },
      { notes: [] },
      { notes: Array.from({ length: 51 }, (_, i) => ({ ...note, ref: `alpha:F-001-T${String(i).padStart(2, '0')}` })) },
      { notes: [{ ...note, extra: 1 }] },
      { notes: [note], extra: 1 },
    ])
      assert.throws(() => parseNotesPrRequest(bad), Error, JSON.stringify(bad).slice(0, 80));
  });
});

describe('F-169-T04 the join: HTTP -> Orange gate -> one PR per repository -> the note leaves the draft', () => {
  const roots: string[] = [];
  after(() => {
    while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true });
  });

  it('proposes, waits for the card, writes the evidence into the step in its own repository, and drops the note', async () => {
    const fake = makeFakeSolution();
    roots.push(fake.root);
    const home = writeSolutionHome(fake.root, fake.coordinator.dir);
    const store = new Store(':memory:', undefined, { home });
    store.codingPrOpener = () => 'https://github.com/example/alpha/pull/7';
    Object.assign(store, {
      proposeNotes: (input: unknown) =>
        proposeNotesFromOrigin({ checkout: fake.coordinator.dir, ...parseNotesPrRequest(input) }),
      act: (action: OwnerAction) => {
        const sortieId = store.ledger.openSortie('owner', action.request.slice(0, 500), 'trusted');
        return store.runAction(sortieId, { tool: action.tool, args: action.args, stage: action.stage ?? 'production' });
      },
    });
    const token = 'n'.repeat(32);
    const server = makeServer(store, token, { language: 'en', timeZone: 'Europe/Rome' });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', () => done()));
    const origin = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`;
    const call = async (method: string, path: string, body?: unknown) => {
      const res = await fetch(origin + path, {
        method,
        headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      return { status: res.status, data: (await res.json()) as Record<string, unknown> };
    };
    try {
      const saved = (
        await call('PUT', '/api/live-index/notes', { ref: 'alpha:F-001-T01', text: 'Use the green paint' })
      ).data.note as { ref: string; text: string; updated: string };
      const kept = (await call('PUT', '/api/live-index/notes', { ref: 'alpha:F-001-T02', text: 'Not this one' })).data
        .note as { ref: string; text: string; updated: string };

      // The proposal names the repositories; a step origin does not have is refused before any card.
      assert.deepEqual((await call('POST', '/api/live-index/notes/propose', { notes: [saved] })).data, {
        ok: true,
        title: 'docs(F-001-T01): owner notes from the NERV Workshop',
        repos: ['alpha'],
      });
      const missing = await call('POST', '/api/live-index/notes/propose', {
        notes: [{ ...saved, ref: 'alpha:F-009-T01' }],
      });
      assert.deepEqual(missing.data, { ok: false, message: 'alpha has no step F-009-T01 on main' });
      assert.equal((await call('POST', '/api/live-index/notes/propose', { notes: [] })).status, 400);

      // Orange: nothing is pushed before the owner approves.
      const act = await call('POST', '/api/actions', {
        request: 'docs(F-001-T01): owner notes from the NERV Workshop',
        tool: 'solution.notes_pr',
        args: { notes: [saved] },
        stage: 'production',
      });
      assert.deepEqual([act.data.outcome, act.data.pattern], ['approval', 'orange']);
      const heads = () =>
        execFileSync('git', ['ls-remote', '--heads', fake.alpha.remote], { encoding: 'utf8' }).trim().split('\n');
      assert.equal(heads().length, 1);

      const result = (await call('POST', `/api/approvals/${String(act.data.approvalId)}`, { decision: 'approve' })).data
        .result as { prUrl: string; prUrls: string[]; branch: string };
      assert.deepEqual(result.prUrls, ['https://github.com/example/alpha/pull/7']);
      assert.equal(remoteHasBranch(fake.alpha.remote, result.branch), true);
      const step = JSON.parse(
        execFileSync('git', ['-C', fake.alpha.remote, 'show', `${result.branch}:docs/work/tasks/F-001-T01.json`], {
          encoding: 'utf8',
        }),
      );
      assert.deepEqual(step.acceptance, [
        `Owner ${saved.updated.slice(0, 10)}, note in the NERV Workshop: "Use the green paint"`,
      ]);
      // Never the coordinator, never the working copy; the temporary worktree is gone.
      assert.equal(remoteHasBranch(fake.coordinator.remote, result.branch), false);
      assert.doesNotMatch(readFileSync(join(fake.alpha.dir, 'docs/work/tasks/F-001-T01.json'), 'utf8'), /NERV/);
      assert.equal(
        execFileSync('git', ['-C', fake.alpha.dir, 'worktree', 'list'], { encoding: 'utf8' }).trim().split('\n').length,
        1,
      );
      // The committed note leaves the draft; the other stays.
      assert.deepEqual(
        ((await call('GET', '/api/live-index/notes')).data.notes as { ref: string }[]).map((n) => n.ref),
        [kept.ref],
      );
    } finally {
      await new Promise<void>((done) => {
        server.close(() => done());
        server.closeAllConnections();
      });
      store.close();
    }
  });

  it('keeps a note the owner changed after the card was made', async () => {
    const fake = makeFakeSolution();
    roots.push(fake.root);
    const home = writeSolutionHome(fake.root, fake.coordinator.dir);
    const store = new Store(':memory:', undefined, { home });
    store.codingPrOpener = () => 'https://github.com/example/alpha/pull/8';
    const sortieId = store.ledger.openSortie('owner', 'notes', 'trusted');
    try {
      const first = store.stepNotes().save({ ref: 'alpha:F-001-T01', text: 'First words' });
      const act = store.runAction(sortieId, {
        tool: 'solution.notes_pr',
        args: { notes: [first] },
        stage: 'production',
      }) as { approvalId?: string };
      store.stepNotes().save({ ref: 'alpha:F-001-T01', text: 'Second words' });
      store.decide(String(act.approvalId), 'approve');
      assert.deepEqual(
        store
          .stepNotes()
          .list()
          .map((n) => n.text),
        ['Second words'],
      );
    } finally {
      store.close();
    }
  });
});
