// B-516-T08: the held steps go with the main to its standby base, and what a base on the version before them does.
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { replicationStatus } from '../src/coordinator-shipping.ts';
import { canonical } from '../src/kaji.ts';
import { heldSteps } from '../src/step-holds.ts';
import { Store } from '../src/store.ts';
import { B, headOf, kaji, readStandby, twoBases } from './fixtures/two-bases.ts';

describe('B-516-T08: a finished step stays held after a coordinator hand-over', () => {
  const STEP = 'alpha:F-001-T01';
  /** A finished job of X: its hold and its Open PR card. */
  const finished = (store: Store, n: number) => {
    const jobId = `f-00${n}-t01-742ada24`;
    store.db
      .prepare('INSERT INTO step_holds(job_id, step, since) VALUES(?, ?, ?)')
      .run(jobId, `alpha:F-00${n}-T01`, new Date().toISOString());
    return store.proposeCodingPr({
      jobId,
      args: {
        worktreePath: `/invented/alpha.worktrees/job-${jobId}`,
        branch: `coding/${jobId}`,
        baseBranch: 'main',
        title: 'Invented',
        body: 'Invented.',
        diffSummary: '1 commit',
        head: 'a'.repeat(40),
      },
    }) as string;
  };
  const heldOn = (home: string) =>
    readStandby(home, (db) => {
      // Read only, as the promoted store: a hold with no row would be made here from its card.
      const rows = (db.prepare('SELECT count(*) AS n FROM step_holds').get() as { n: number }).n;
      const held = [...heldSteps(db)].map(([step, h]) => `${step} ${h.state}`).sort();
      assert.equal(rows, held.length, 'the rows came from the main');
      return held;
    });

  it('with a card that waits and with a push that failed, by seed and by batch', async () => {
    const t = await twoBases();
    try {
      const { x, b } = t;
      finished(x.store, 1);
      assert.match(await kaji(x.home, x.store, ['standby', B]), /Seeded NERV-02/);
      assert.deepEqual(heldOn(b.home), [`${STEP} card`]);
      x.store.codingPrOpener = () => {
        throw new Error('invented');
      };
      x.store.decide(finished(x.store, 2), 'approve', 'owner');
      await x.lease.shipper(x.link).tick();
      assert.deepEqual(readStandby(b.home, headOf), headOf(x.store.db));
      assert.deepEqual(heldOn(b.home), [`${STEP} card`, 'alpha:F-002-T01 failed']);
    } finally {
      await t.close();
    }
  });

  it('a standby on the older version refuses the batch; updated, it goes on where it stopped', async () => {
    const t = await twoBases();
    try {
      const { x, b } = t;
      await kaji(x.home, x.store, ['standby', B]);
      const seeded = readStandby(b.home, headOf);
      finished(x.store, 1);
      // The older version's own check: a table it does not know makes the whole batch invalid.
      const replicate = x.link.replicate.bind(x.link);
      x.link.replicate = async (to, batch, lease) =>
        batch.changes.some((c) => c.table === 'step_holds')
          ? { ok: false, reason: 'invalid_batch', expectedSeq: 0 }
          : replicate(to, batch, lease);
      const shipper = x.lease.shipper(x.link);
      assert.equal(await shipper.tick(), 'refused');
      assert.match(replicationStatus(x.store.db).peer?.lastError ?? '', /refused a batch/);
      assert.deepEqual(readStandby(b.home, headOf), seeded, 'it keeps the older data');
      x.link.replicate = replicate;
      await shipper.tick();
      assert.deepEqual(readStandby(b.home, headOf), headOf(x.store.db));
      assert.deepEqual(heldOn(b.home), [`${STEP} card`]);
    } finally {
      await t.close();
    }
  });
});

describe('B-516-T08: a copy from a main on the version before step_holds', () => {
  it('is taken by a newer standby, whose own table stays there and empty', () => {
    const dir = mkdtempSync(join(tmpdir(), 'nerv-b516-t11-'));
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const source = new Store(':memory:');
    const standby = new Store(join(dir, 'coordinator-standby.sqlite'));
    try {
      const exported = source.exportCoordinatorSnapshot({
        root: 'root-fp-1',
        sourceBaseId: 'NERV-01',
        coordinatorEpoch: 4,
        coordinatorFence: 10,
        headSeq: 50,
        privateKey,
      });
      // The older main names every table it knows, and not this one.
      const { step_holds: _table, ...tables } = exported.tables;
      const { step_holds: _count, ...tableCounts } = exported.manifest.tableCounts;
      assert.ok(_table, 'this version names the table');
      const manifest = {
        ...exported.manifest,
        tableCounts,
        sha256: createHash('sha256').update(canonical(tables), 'utf8').digest('hex'),
      };
      const signature = sign(null, Buffer.from(canonical(manifest), 'utf8'), privateKey).toString('base64');
      standby.importStandbySnapshot({
        frames: [Buffer.from(JSON.stringify({ manifest, signature, tables }), 'utf8')],
        publicKey,
        expectedRoot: 'root-fp-1',
        expectedMainBaseId: 'NERV-01',
      });
      assert.equal((standby.db.prepare('SELECT count(*) AS n FROM step_holds').get() as { n: number }).n, 0);
    } finally {
      source.close();
      standby.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
