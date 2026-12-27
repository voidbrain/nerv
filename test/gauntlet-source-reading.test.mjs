// @ts-check
// B-444-T14: `pending` and `all` ask a source key for every case. One pass reads the source tree once; every later pass
// and every batch reads it again, so a changed file is always seen and a stored key is never older than its batch.
// The readings are counted, and a source file "changes", inside this process only: no file of the repository is written.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { caseHash, hash } from '@voidbrain/gauntlet-protocol';
import { main, readSystemPackWithInputs, systemSourceKey, withGauntletSettings } from '../tools/gauntlet.mjs';
import { sourceInputs } from '../tools/evaluate.mjs';

const SLOW_HOST = { timeout: 120_000 };
// Two cheap system cases that both declare this file among their inputs.
const CHANGED = 'src/policy.ts';
const FIRST = 'policy';
const SECOND = 'external-project-intake';
const { pack: system, caseInputs } = readSystemPackWithInputs();
const original = fs.readFileSync(CHANGED);
/** The file's text at a version; version 0 is the committed file. @param {number} version */
const textAt = (version) => (version ? Buffer.concat([original, Buffer.from(`\n// version ${version}\n`)]) : original);
const inputs = sourceInputs(process.cwd(), false);
/** The key a case has when the file is at this version. @param {string} id @param {number} version */
const keyAt = (id, version) =>
  systemSourceKey(system, id, { ...inputs, [CHANGED]: createHash('sha256').update(textAt(version)).digest('hex') });

/** Counts the readings of the source tree and serves CHANGED at `tree.version`. @param {import('node:test').TestContext} t */
function watchTree(t) {
  const tree = { version: 0, readings: 0, onRead: () => {} };
  const { readFileSync } = fs;
  const { spawnSync } = childProcess;
  const path = resolve(CHANGED);
  fs.readFileSync = /** @type {typeof readFileSync} */ (
    (/** @type {any} */ file, /** @type {any[]} */ ...rest) => {
      if (typeof file !== 'string' || resolve(file) !== path) return readFileSync(file, ...rest);
      const text = textAt(tree.version);
      tree.onRead();
      return text;
    }
  );
  // Each reading asks Git once which files it ignores.
  childProcess.spawnSync = /** @type {typeof spawnSync} */ (
    (/** @type {any} */ command, /** @type {any} */ args, /** @type {any[]} */ ...rest) => {
      if (command === 'git' && args[0] === 'check-ignore') tree.readings++;
      return spawnSync(command, args, ...rest);
    }
  );
  syncBuiltinESMExports();
  t.after(() => {
    fs.readFileSync = readFileSync;
    childProcess.spawnSync = spawnSync;
    syncBuiltinESMExports();
  });
  return tree;
}
/** A temporary ledger in which these cases passed at version 0. @param {import('node:test').TestContext} t @param {string[]} ids */
function ledgerWith(t, ids) {
  const dir = fs.mkdtempSync(join(fs.realpathSync(tmpdir()), 'nerv-gauntlet-reading-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const ledger = join(dir, 'ledger.json');
  const entries = system.cases
    .filter((c) => ids.includes(c.id))
    .map((c) => ({
      pack: system.id,
      packVersion: system.version,
      case: c.id,
      caseHash: caseHash(c),
      profileHash: null,
      status: 'passed',
      reportHash: 'c'.repeat(64),
      finished: '2026-11-11T00:00:00.000Z',
      modelDigest: null,
      runtimeHash: 'a'.repeat(64),
      scenarioHash: null,
      sourceKey: keyAt(c.id, 0),
    }));
  fs.writeFileSync(ledger, JSON.stringify({ schemaVersion: 2, entries }));
  return { dir, ledger };
}
/** @param {string[]} lines @param {string} id */
const lineOf = (lines, id) => lines.find((l) => l.startsWith(`${system.id}/${id} `));

test('B-444-T14: one pass reads the source tree once and the next pass sees a changed file', SLOW_HOST, async (t) => {
  for (const id of [FIRST, SECOND]) assert.ok(caseInputs.get(id)?.includes(CHANGED), `${id} follows ${CHANGED}`);
  const { ledger } = ledgerWith(t, [FIRST, SECOND]);
  const tree = watchTree(t);
  await withGauntletSettings({ NERV_GAUNTLET_LEDGER: ledger }, async () => {
    const before = (await main(['pending'])).pendingLines;
    assert.equal(tree.readings, 1, '`pending` reads the tree once for all its cases');
    assert.equal(lineOf(before, FIRST), undefined);
    assert.equal(lineOf(before, SECOND), undefined);

    tree.version = 1;
    tree.readings = 0;
    const after = (await main(['pending'])).pendingLines;
    assert.equal(tree.readings, 1, 'the next pass makes its own reading');
    for (const id of [FIRST, SECOND]) assert.equal(lineOf(after, id), `${system.id}/${id} (source-changed)`);

    tree.version = 0;
    tree.readings = 0;
    const plan = (await main(['all'])).plan.find((/** @type {any} */ p) => p.pack === system.id);
    assert.equal(tree.readings, 1, 'the plan of `all` reads the tree once');
    assert.deepEqual(plan.reuse.map((/** @type {any} */ r) => r.case).sort(), [FIRST, SECOND].sort());
  });
});

test(
  'B-444-T14: a result is stored with the key of its own batch, not of the pass that listed it',
  SLOW_HOST,
  async (t) => {
    const covered = system.cases.map((c) => c.id).filter((id) => id !== FIRST && id !== SECOND);
    const { dir, ledger } = ledgerWith(t, covered);
    const tree = watchTree(t);
    // The file changes as soon as the listing pass has read it, so before the first batch starts.
    let listed = false;
    tree.onRead = () => {
      if (!listed) tree.version = 1;
      listed = true;
    };
    /** @type {[string, string][]} */
    const given = [];
    const services = {
      execute: async (
        /** @type {any} */ pack,
        /** @type {any} */ _profile,
        /** @type {any} */ limits,
        /** @type {any} */ options,
      ) => {
        const [c] = pack.cases;
        if (c.id === FIRST || c.id === SECOND) given.push([c.id, options.sourceKey]);
        // It changes again while the first batch runs, so before the second one starts.
        tree.version = 2;
        const { id, layer, split, capabilities, critical } = c;
        return {
          kind: 'fresh',
          report: {
            schemaVersion: 1,
            id: 'neutral-b444-' + id,
            pack: pack.id,
            packVersion: pack.version,
            caseCount: 1,
            packHash: hash(pack),
            registryHash: null,
            profile: null,
            profileHash: null,
            modelDigest: null,
            started: '2026-11-12T00:00:00.000Z',
            finished: '2026-11-12T00:00:01.000Z',
            sourceStable: true,
            sourceKey: options.sourceKey,
            limits,
            results: [
              {
                id,
                iteration: 1,
                layer,
                split,
                capabilities,
                critical,
                status: 'passed',
                durationMs: 1,
                tokens: null,
                reason: null,
                adapterHash: 'd'.repeat(64),
              },
            ],
            passed: true,
            complete: true,
            promotion: false,
            usage: { outputTokens: 0 },
            runtime: { provider: null, node: 'neutral', platform: 'neutral', arch: 'neutral' },
          },
        };
      },
    };
    await withGauntletSettings({ NERV_GAUNTLET_LEDGER: ledger }, async () => {
      await main(['all', '--execute', '--out-dir=' + join(dir, 'out')], services);
      const expected = [
        [FIRST, keyAt(FIRST, 1)],
        [SECOND, keyAt(SECOND, 2)],
      ];
      assert.deepEqual(given, expected, 'each batch runs with a key read just before it');
      const { entries } = JSON.parse(fs.readFileSync(ledger, 'utf8'));
      const stored = (/** @type {string} */ id) => entries.find((/** @type {any} */ e) => e.case === id)?.sourceKey;
      assert.deepEqual(
        [FIRST, SECOND].map((id) => [id, stored(id)]),
        expected,
        'and is stored with that key',
      );
      // The first result is older than the last change, so it is pending again; the second is not.
      const lines = (await main(['pending'])).pendingLines;
      assert.equal(lineOf(lines, FIRST), `${system.id}/${FIRST} (source-changed)`);
      assert.equal(lineOf(lines, SECOND), undefined);
    });
  },
);
