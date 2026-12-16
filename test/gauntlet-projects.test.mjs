// @ts-check
// F-120-T11 (owner decision 2026-11-26, "ok to all"; "nerv and all modules will need to work with Italian"): NERV's
// campaign takes another project's pack from its tagged release (tag `<pack>-<version>`, e.g. grover-v1-1.3.0) and
// records it like its own packs; a project pack without a tag is refused, and one without Italian cases is reported,
// not run. No real model runs here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { main, projectPacks, withGauntletSettings } from '../tools/gauntlet.mjs';

const sha256 = (text) => createHash('sha256').update(text).digest('hex');

test('F-120-T11: grover-v1 is consumed from its tag grover-v1-1.3.0, with its Italian cases', async () => {
  const grover = projectPacks().find((p) => p.pack.id === 'grover');
  assert.ok(grover, 'grover-v1 is a consumed project pack');
  assert.equal(grover.tag, 'grover-v1-1.3.0');
  assert.equal(grover.pack.version, '1.3.0');
  assert.ok(grover.pack.cases.some((c) => c.capabilities.includes('italian')));
  const listed = /** @type {any} */ (await main(['packs']));
  assert.deepEqual(
    listed.packs.find((p) => p.id === 'grover'),
    { id: 'grover', version: '1.3.0', cases: grover.pack.cases.length, source: 'project' },
  );
  assert.deepEqual(listed.projectPacksNotRun, {});
  // The index links the case set to the tagged release.
  assert.match(
    readFileSync('docs/test-capability-index.md', 'utf8'),
    /\[grover@1\.3\.0 \/ alerts-it-regression\]\(https:\/\/github\.com\/voidbrain\/Grover\/blob\/grover-v1-1\.3\.0\/evals\/gauntlet\/grover-v1\.json\)/,
  );
});

test('F-120-T11: a project pack without a matching tag or with an edited copy is refused; one without Italian is reported, not run', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nerv-project-packs-'));
  mkdirSync(join(dir, 'projects'));
  const pack = (italian) => ({
    schemaVersion: 1,
    id: 'neutral',
    version: '1.0.0',
    cases: [
      {
        id: 'ask-en-regression',
        layer: 'model',
        split: 'regression',
        capabilities: italian ? ['structured-output', 'italian'] : ['structured-output'],
        critical: false,
        expensive: false,
        messages: [{ role: 'user', content: 'Return {"ok":true} as JSON.' }],
        expected: { kind: 'json', value: { ok: true } },
        responseFormat: 'json',
      },
    ],
  });
  const consume = async (italian, entry) => {
    const text = JSON.stringify(pack(italian));
    writeFileSync(join(dir, 'projects/neutral-v1-1.0.0.json'), text);
    const config = join(dir, 'consumption.json');
    const project = {
      tag: 'neutral-v1-1.0.0',
      repository: 'https://github.com/example/neutral',
      source: 'evals/gauntlet/neutral-v1.json',
      file: 'projects/neutral-v1-1.0.0.json',
      sha256: sha256(text),
      ...entry,
    };
    writeFileSync(config, JSON.stringify({ schemaVersion: 1, exclude: {}, projectPacks: [project] }));
    return withGauntletSettings({ NERV_GAUNTLET_CONSUMPTION: config }, () => main(['packs']));
  };
  const listed = /** @type {any} */ (await consume(true, {}));
  assert.ok(listed.packs.some((p) => p.id === 'neutral' && p.source === 'project'));
  await assert.rejects(consume(true, { tag: undefined }), /neutral-v1-1\.0\.0\.json has no release tag/);
  await assert.rejects(
    consume(true, { tag: 'neutral-v1-0.9.0' }),
    /tag neutral-v1-0\.9\.0 does not name neutral 1\.0\.0/,
  );
  await assert.rejects(consume(true, { sha256: '0'.repeat(64) }), /differs from its tagged release/);
  const silent = /** @type {any} */ (await consume(false, {}));
  assert.equal(
    silent.packs.some((p) => p.id === 'neutral'),
    false,
  );
  assert.deepEqual(silent.projectPacksNotRun, { 'neutral-v1-1.0.0': 'no Italian cases' });
});
