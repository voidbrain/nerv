// F-185-T79: a job with no queue tool says in its last message that its step is too big; the mark is kept all the same.
// Invented data, the real supervisor, job runner and store; the agent is a fake.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { A1, git, ok, ownerSaves, setup } from './fixtures/queue-grant.ts';

describe('F-185-T79 a job without the queue tool', { skip: process.platform === 'win32' }, () => {
  const says = (testSummary: string) => ({ ...ok, testSummary });
  const run = async (agentDoes: NonNullable<Parameters<typeof setup>[0]>['agentDoes'], before = '') => {
    const h = setup({ agentDoes });
    h.store.db.exec(before);
    h.queues.freeze(1, [A1]);
    await h.supervisor.tick();
    ownerSaves(h);
    await h.supervisor.tick();
    await h.settled();
    const marks = h.store.db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'queue_too_big'").get()
      ? (h.store.db.prepare('SELECT step, note FROM queue_too_big').all() as { step: string; note: string }[])
      : [];
    const step = h.store.db.prepare('SELECT state, note FROM queue_steps WHERE step = ?').get(A1) as {
      state: string;
      note: string | null;
    };
    const job = h.store.db.prepare('SELECT state FROM queue_jobs WHERE step = ?').get(A1) as { state: string };
    return { step, job: job.state, marks: marks.map((m) => ({ ...m })) };
  };

  it('sets its step aside with the mark when its last message has the line', async () => {
    const r = await run(() => says('I read it all.\nNERV-TOO-BIG It touches the store, the page and two tools.'));
    const note = 'It touches the store, the page and two tools.';
    assert.deepEqual([r.step.state, r.step.note, r.marks], ['skipped', note, [{ step: A1, note }]]);
  });

  it('not from other words, and not when it left work on its branch', async () => {
    const words = await run(() => says('This is too big for one job. NERV-TOO-BIG is a line I do not write.'));
    assert.deepEqual([words.step.state === 'skipped', words.marks], [false, []]);
    const built = await run((worktree) => {
      writeFileSync(join(worktree, 'b.txt'), 'b\n');
      git(worktree, 'add', '.');
      git(worktree, 'commit', '-qm', 'a part');
      return says('NERV-TOO-BIG The rest.');
    });
    assert.deepEqual([built.step.state === 'skipped', built.marks], [false, []]);
  });

  it('ends its job also when the words after the line are no note NERV takes', async () => {
    const r = await run(() =>
      says('NERV-TOO-BIG outcome: owner | matter: money | question: Is src/store.ts right? Or not?'),
    );
    assert.notEqual(r.job, 'running');
    assert.deepEqual([r.step.state, r.marks.length], ['skipped', 1]);
    assert.match(r.step.note ?? '', /too big for one job/);
  });

  it('ends its job also when the store cannot keep the mark, and leaves the step as it was', async () => {
    const broken =
      'CREATE TABLE queue_too_big(step TEXT NOT NULL, queue INTEGER NOT NULL, batch INTEGER NOT NULL, note TEXT NOT NULL, ' +
      'at TEXT NOT NULL, hours REAL, PRIMARY KEY(step, queue, batch));' +
      "CREATE TRIGGER no_mark BEFORE INSERT ON queue_too_big BEGIN SELECT RAISE(ABORT, 'disk is full'); END;";
    const r = await run(() => says('NERV-TOO-BIG It touches the store and the page.'), broken);
    assert.notEqual(r.job, 'running');
    assert.deepEqual([r.step.state === 'skipped', r.marks], [false, []]);
  });
});
