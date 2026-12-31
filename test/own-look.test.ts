// F-185-T53: NERV makes the look a step waits for where its own data already answers it. The look alone, then across the
// join: the step's acceptance → sweep proposal → supervisor → the step's mark and the owner's inbox. Invented data.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { batchBrief, jobBrief } from '../src/batch-brief.ts';
import { formatDate } from '../src/dates.ts';
import { DUTIES, ROLES } from '../src/keeper-duties.ts';
import type { WorkGraphNode } from '../src/live-index.ts';
import { ownLook, sweepReads, type LookData } from '../src/own-look.ts';
import { DEFAULT_QUEUE_RUNNER } from '../src/queue-runs.ts';
import { QueueStore } from '../src/queue-store.ts';
import { LATE_SWEEP_EVERY_MS, QueueSupervisor } from '../src/queue-supervisor.ts';
import { looksIn, type StepEvidence } from '../src/queue-sweep.ts';
import type { LastDone } from '../src/role-times.ts';

const NOW = new Date('2030-01-08T10:00:00.000Z');
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000);
const role = ROLES.find((r) => r.by?.length && r.seen && !r.step)!;
const duty = DUTIES.find((d) => d.look === 'hourly')!;
const last = (at: Date | null, result: LastDone['result']): LastDone => ({
  at: at?.toISOString() ?? null,
  result,
  read: 0,
  unread: 0,
  found: 0,
  next: null,
  since: null,
});
/** A time as the owner reads it: in his zone, never as the computer keeps it. */
const OWNER = { now: NOW, timeZone: 'Europe/Rome' };
const read = (at: Date, language: 'en' | 'it' = 'en') => {
  const { short, time } = formatDate(at.toISOString(), language, OWNER);
  return `${short} ${time}`;
};
/** The service started an hour ago with the step's change. */
const seen = (l: LastDone): LookData => ({
  times: { roles: { [role.id]: l }, duties: { [duty.id]: l } },
  since: ago(60),
});

describe('F-185-T53 a look at what a role or a duty last left', () => {
  for (const look of [
    { kind: 'role', id: role.id },
    { kind: 'duty', id: duty.id },
  ] as const) {
    it(`a ${look.kind} that ran since the service has the change is answered, with what it left and when`, () => {
      const made = ownLook(look, seen(last(ago(5), 'done')), OWNER, 'en');
      assert.ok(made.answered);
      assert.ok(made.saw.includes(look.id));
      assert.ok(made.saw.includes(read(ago(5))));
      assert.ok(made.saw.includes(read(NOW)));
    });

    it(`a ${look.kind} that left nothing, failed, or ran only before the change stays open, with what to look at`, () => {
      for (const l of [last(null, null), last(ago(5), 'failed'), last(ago(5), 'partly'), last(ago(61), 'done')]) {
        const made = ownLook(look, seen(l), OWNER, 'en');
        assert.ok(!made.answered, String(l.result));
        assert.ok(made.lookAt.includes(look.id));
      }
    });
  }

  it('a role with a step still open is judged by its run: what it left, and how old that is', () => {
    const open = ROLES.find((r) => r.by?.length && r.seen?.within && r.step)!;
    const look = { kind: 'role', id: open.id } as const;
    const of = (l: LastDone, since: Date) =>
      ownLook(look, { times: { roles: { [open.id]: l }, duties: {} }, since }, OWNER, 'en');
    assert.equal(of(last(ago(5), 'done'), ago(60)).answered, true);
    assert.equal(of(last(ago(5), 'found'), ago(60)).answered, true);
    assert.equal(of(last(ago(5), 'failed'), ago(60)).answered, false);
    const old = open.seen!.within! * 60 + 1;
    assert.equal(of(last(ago(old), 'done'), ago(old + 60)).answered, false, 'a run older than its rhythm');
  });

  for (const [language, said] of [
    ['en', ['done', 'done, with findings']],
    ['it', ['fatto', 'fatto, con rilievi']],
  ] as const)
    it(`says that it ran, when and with what result, in ${language}`, () => {
      for (const [i, result] of (['done', 'found'] as const).entries()) {
        const made = ownLook({ kind: 'role', id: role.id }, seen(last(ago(5), result)), OWNER, language);
        assert.ok(made.answered);
        const ran = language === 'en' ? 'ran on' : 'ha girato il';
        assert.ok(made.saw.includes(`${role.id} ${ran} ${read(ago(5), language)}: ${said[i]};`), made.saw);
      }
    });

  it('a service that does not run the change yet answers nothing', () => {
    assert.equal(ownLook({ kind: 'role', id: role.id }, null, OWNER, 'en').answered, false);
  });

  it('a name that is in no table stays open and is named', () => {
    const made = ownLook({ kind: 'role', id: 'nobody' }, seen(last(ago(5), 'done')), OWNER, 'en');
    assert.ok(!made.answered && made.lookAt.includes('nobody'));
  });

  it('is said in Italian too', () => {
    const made = ownLook({ kind: 'role', id: role.id }, seen(last(ago(5), 'done')), OWNER, 'it');
    assert.ok(made.answered && made.saw.startsWith('ruolo '));
    assert.ok(made.answered && made.saw.includes(read(ago(5), 'it')));
  });

  it('is read only from its exact mark, never guessed from words', () => {
    assert.deepEqual(looksIn(['It works.', 'Left: a look at the planner role.', '[look: planner]']), []);
    assert.deepEqual(looksIn(['Left: it runs [look: role planner]', '[look: duty main-ci]']), [
      { kind: 'role', id: 'planner' },
      { kind: 'duty', id: 'main-ci' },
    ]);
  });

  it('every brief says how to write it', () => {
    const batch = { queue: 1, batch: 1, steps: [] };
    for (const text of [jobBrief(batch), batchBrief(batch)]) assert.match(text, /\[look: role <id>\]/);
  });
});

describe('F-185-T53 a look that NERV cannot make says why, each cause in its own words', () => {
  const git = (dir: string, ...args: string[]) =>
    execFileSync('git', ['-C', dir, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();

  it('another project, an unknown running commit, an unread copy of the code, a service that is behind', async () => {
    const clones = mkdtempSync(join(tmpdir(), 'nerv-own-look-'));
    try {
      const clone = join(clones, 'nerv.git');
      execFileSync('git', ['init', '-q', '-b', 'main', clone]);
      const commit = (m: string) => (
        git(clone, 'commit', '-q', '--allow-empty', '-m', m),
        git(clone, 'rev-parse', 'HEAD')
      );
      const [first, second] = [commit('one'), commit('two')];
      const times = async () => seen(last(ago(5), 'done')).times;
      const ask = (repo: string, merged: string, running: string | null, where = clones) =>
        sweepReads(ago(60), times, { clones: where, running: () => running }).lookData(repo, merged);
      const look = { kind: 'role', id: role.id } as const;
      assert.equal(ownLook(look, await ask('nerv', first, second), OWNER, 'en').answered, true);
      for (const language of ['en', 'it'] as const) {
        const said = [
          await ask('bricks', first, second),
          await ask('nerv', first, null),
          await ask('nerv', first, second, join(clones, 'none')),
          await ask('nerv', second, first),
          seen(last(null, null)),
        ].map((data) => ownLook(look, data, OWNER, language));
        const words = said.map((m) => (m.answered ? '' : m.lookAt));
        assert.ok(words.every((w) => w.includes(role.id)));
        assert.equal(new Set(words).size, 5, words.join('\n'));
        const never = said.map((m) => !m.answered && m.never === true);
        assert.deepEqual(never, [true, false, false, false, false], 'only another project’s step has no later answer');
      }
    } finally {
      rmSync(clones, { recursive: true, force: true });
    }
  });
});

const STEP = 'nerv:F-001-T01';

/** A step done on PR 7, merged an hour and a half ago with CI green, in a batch that has closed. */
async function sweep(acceptance: string[], data: LookData | null, mergedAt = ago(90)) {
  const db = new DatabaseSync(':memory:');
  const q = new QueueStore(db);
  let now = new Date(NOW.getTime() - LATE_SWEEP_EVERY_MS);
  q.freeze(1, [STEP], ago(300));
  q.progress(1, STEP, { state: 'done', pr: 7, note: 'built' }, now);
  q.sweep(1, 'skipped', 'its PR was open', now);
  const ci = { databaseId: 9, workflowName: 'CI', status: 'completed', conclusion: 'success', attempt: 1 };
  const evidence: StepEvidence = {
    task: { acceptance },
    pr: { state: 'MERGED', mergeCommit: 'abcdef1234567', mergedAt: mergedAt.toISOString() },
    runs: [{ ...ci, event: 'push', headBranch: 'main' }],
  };
  const asked: string[] = [];
  const said: string[] = [];
  const supervisor = new QueueSupervisor({
    db,
    settings: () => ({ queues: 0 }),
    nodes: async () => [{ id: STEP, repo: 'nerv', state: 'available', status: 'implemented' } as WorkGraphNode],
    repos: () => ['nerv'],
    queueRunner: () => DEFAULT_QUEUE_RUNNER,
    localModel: () => undefined,
    language: () => 'en',
    note: () => undefined,
    approval: () => null,
    act: async () => ({ approvalId: 'ap-1', outcome: 'approval', reason: 'invented' }),
    startStep: async () => ({ state: 'failed', reason: 'not in this test' }),
    timeZone: () => OWNER.timeZone,
    sweepEvidence: () => new Map([[STEP, evidence]]),
    lookData: async (repo, commit) => {
      asked.push(`${repo} ${commit}`);
      return data;
    },
    notify: (m) => said.push(m),
    now: () => now,
  });
  now = NOW;
  await supervisor.tick();
  return { late: q.lateSweeps()[0]!, note: q.current(1)!.steps[0]!.note!, said: said.join('\n'), asked };
}

describe('F-185-T53 a step that waits for a look', () => {
  const LOOK = `2030-01-07, built. Left: it runs on the installed NERV [look: role ${role.id}]`;

  it('is marked with what NERV saw and when, and the owner is not asked to look', async () => {
    const r = await sweep(['It works.', LOOK], seen(last(ago(5), 'done')));
    assert.deepEqual(r.asked, ['nerv abcdef1234567']);
    assert.equal(r.late.verdict, 'close');
    for (const text of [r.late.reason, r.note, r.said]) {
      assert.ok(text.includes(role.id), text);
      assert.ok(text.includes(read(ago(5))), text);
    }
    assert.match(r.note, /^built · /);
    assert.doesNotMatch(r.said, /only you can check/);
    assert.doesNotMatch(r.said, /nothing for you|can be closed/, 'one good run says that it ran, no more');
  });

  it('waits while the data may still come, and says nothing yet', async () => {
    const r = await sweep(['It works.', LOOK], seen(last(null, null)));
    assert.equal(r.late.verdict, 'wait');
    assert.ok(r.late.reason.includes(role.id));
    assert.equal(r.note, 'built');
    assert.equal(r.said, '');
  });

  it('goes to the owner with what to look at when the data did not come in three days', async () => {
    const r = await sweep(['It works.', LOOK], seen(last(null, null)), ago(3 * 24 * 60 + 1));
    assert.equal(r.late.verdict, 'owner');
    assert.match(r.said, /only you can check/);
    assert.ok(r.said.includes(role.id));
  });

  it('goes to the owner at once when a look names nothing NERV has', async () => {
    const r = await sweep(['It works.', LOOK, '[look: role nobody]'], seen(last(ago(5), 'done')));
    assert.equal(r.late.verdict, 'owner');
    assert.ok(r.said.includes('nobody'));
  });

  it('that also names a check of the owner stays the owner’s, whatever the data say', async () => {
    const r = await sweep(['A visual check by the owner.', LOOK], seen(last(ago(5), 'done')));
    assert.equal(r.late.verdict, 'owner');
    assert.deepEqual(r.asked, []);
  });

  it('a step with no look closes on its PR as before', async () => {
    const r = await sweep(['It works.'], seen(last(ago(5), 'done')));
    assert.match(r.late.reason, /^PR #7 merged/);
    assert.deepEqual(r.asked, []);
  });
});
