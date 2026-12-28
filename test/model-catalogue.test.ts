// F-161-T01: model catalogue API (category, size, capabilities, gauntlet ledger strength) and config category overrides.
// Neutral invented model names, digests and ledger files only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateModels } from '../src/model.ts';
import {
  buildModelCatalogue,
  classifyModelCategory,
  parseParameterBillions,
  readLedgerRows,
  strengthRank,
} from '../src/model-catalogue.ts';
import { Runtime } from '../src/runtime.ts';
import { makeServer } from '../src/server.ts';

function sha(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

test('F-161-T01: classifyModelCategory applies owner overrides, coding names/families, capabilities and general fallback', () => {
  assert.deepEqual(classifyModelCategory({ name: 'aurora:14b', capabilities: ['completion', 'tools'] }), {
    category: 'general',
    source: 'inferred',
  });
  assert.deepEqual(classifyModelCategory({ name: 'northstar-coder:7b', capabilities: ['completion'] }), {
    category: 'coding',
    source: 'inferred',
  });
  assert.deepEqual(classifyModelCategory({ name: 'devstral-small:24b', capabilities: ['completion'] }), {
    category: 'coding',
    source: 'inferred',
  });
  assert.deepEqual(classifyModelCategory({ name: 'Codestral:22b', capabilities: ['completion'] }), {
    category: 'coding',
    source: 'inferred',
  });
  assert.deepEqual(classifyModelCategory({ name: 'cobalt:8b', family: 'synth-coder', capabilities: ['completion'] }), {
    category: 'coding',
    source: 'inferred',
  });
  assert.deepEqual(
    classifyModelCategory({ name: 'cobalt-alt:8b', families: ['base', 'devstral-v2'], capabilities: ['completion'] }),
    { category: 'coding', source: 'inferred' },
  );
  assert.deepEqual(classifyModelCategory({ name: 'prism-vl:12b', capabilities: ['completion', 'vision'] }), {
    category: 'vision',
    source: 'inferred',
  });
  assert.deepEqual(classifyModelCategory({ name: 'vector-mini:latest', capabilities: ['embedding'] }), {
    category: 'embedding',
    source: 'inferred',
  });
  assert.deepEqual(
    classifyModelCategory({ name: 'aurora:14b', capabilities: ['completion'] }, { 'aurora:14b': 'coding' }),
    { category: 'coding', source: 'override' },
  );
  assert.deepEqual(
    classifyModelCategory(
      { name: 'northstar-coder:7b', capabilities: ['completion'] },
      { 'northstar-coder:7b': 'general' },
    ),
    { category: 'general', source: 'override' },
  );
});

test('F-161-T01: validateModels accepts models.categories overrides and rejects invalid entries', () => {
  const valid = validateModels({
    categories: {
      'aurora:14b': 'coding',
      'prism-vl:12b': 'vision',
      'vector-mini:latest': 'embedding',
      'northstar-coder:7b': 'general',
    },
  });
  assert.deepEqual(valid.categories, {
    'aurora:14b': 'coding',
    'prism-vl:12b': 'vision',
    'vector-mini:latest': 'embedding',
    'northstar-coder:7b': 'general',
  });
  assert.throws(() => validateModels({ categories: { 'aurora:14b': 'fast' } }), /categories/i);
  assert.throws(() => validateModels({ categories: { '': 'coding' } }), /categories/i);
  assert.throws(() => validateModels({ categories: ['coding'] }), /categories/i);
});

test('F-161-T01: strengthRank orders by gauntlet pass rate first, then parameter size, then unranked', () => {
  assert.equal(parseParameterBillions('27B'), 27);
  assert.equal(parseParameterBillions('12.2B'), 12.2);
  assert.equal(parseParameterBillions('500M'), 0.5);
  assert.equal(parseParameterBillions(null), null);

  const rankedHighBig = strengthRank({
    strength: { passRate: 0.9, passed: 9, total: 10, packs: 2 },
    parameters: '27B',
  });
  const rankedHighSmall = strengthRank({
    strength: { passRate: 0.9, passed: 9, total: 10, packs: 2 },
    parameters: '12B',
  });
  const rankedMidHuge = strengthRank({
    strength: { passRate: 0.8, passed: 8, total: 10, packs: 2 },
    parameters: '70B',
  });
  const unrankedHuge = strengthRank({ strength: null, parameters: '70B' });
  const unrankedSmall = strengthRank({ strength: null, parameters: '7B' });
  const unknown = strengthRank({ strength: null, parameters: null });

  assert.ok(rankedHighBig! > rankedHighSmall!, 'same pass rate breaks ties by parameter size');
  assert.ok(rankedHighSmall! > rankedMidHuge!, 'higher pass rate beats larger size');
  assert.ok(rankedMidHuge! > unrankedHuge!, 'scored model ranks above unscored model');
  assert.ok(unrankedHuge! > unrankedSmall!, 'unscored models rank by parameter size');
  assert.equal(unknown, undefined, 'model with neither strength nor size has no numeric rank');
});

test(
  'F-161-T01: GET /api/models/catalogue lists local and cloud models with category, size, capabilities and ledger strength',
  { timeout: 30000 },
  async () => {
    const digestAurora = 'a'.repeat(64);
    const digestCoder = 'b'.repeat(64);
    const digestVision = 'c'.repeat(64);
    const digestEmbed = 'd'.repeat(64);
    const ollama = createServer((req, res) => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/api/tags') {
        res.end(
          JSON.stringify({
            models: [
              {
                name: 'aurora:27b',
                digest: 'sha256:' + digestAurora,
                size: 16_000_000_000,
                details: { parameter_size: '27B', family: 'aurora', families: ['aurora'] },
              },
              {
                name: 'northstar-coder:14b',
                digest: digestCoder,
                size: 8_500_000_000,
                details: { parameter_size: '14B', family: 'qwen-coder', families: ['qwen-coder'] },
              },
              {
                name: 'prism-vl:12b',
                digest: digestVision,
                size: 7_200_000_000,
                details: { parameter_size: '12B', family: 'prism', families: ['prism', 'clip'] },
              },
              {
                name: 'vector-mini:latest',
                digest: digestEmbed,
                size: 300_000_000,
                details: { parameter_size: '137M', family: 'bert' },
              },
            ],
          }),
        );
        return;
      }
      if (req.url === '/api/show' && req.method === 'POST') {
        let raw = '';
        req.on('data', (c) => (raw += c));
        req.on('end', () => {
          const { model } = JSON.parse(raw) as { model: string };
          if (model === 'prism-vl:12b') {
            res.end(JSON.stringify({ capabilities: ['completion', 'vision', 'tools'] }));
          } else if (model === 'vector-mini:latest') {
            res.end(JSON.stringify({ capabilities: ['embedding'] }));
          } else if (model === 'aurora:27b') {
            res.end(JSON.stringify({ capabilities: ['completion', 'tools', 'thinking'] }));
          } else {
            res.writeHead(404);
            res.end(JSON.stringify({ error: 'show not supported for model' }));
          }
        });
        return;
      }
      res.writeHead(404).end('{}');
    });
    await new Promise<void>((d) => ollama.listen(0, '127.0.0.1', d));
    const ollamaUrl = `http://127.0.0.1:${(ollama.address() as { port: number }).port}`;

    const home = mkdtempSync(join(tmpdir(), 'nerv-catalogue-'));
    const ledgerDir = join(home, 'gauntlet');
    const profilesDir = join(ledgerDir, 'profiles');
    mkdirSync(profilesDir, { recursive: true });

    const cloudProfile = { schemaVersion: 1, id: 'cloud-test', model: 'cloud-orbit-1' };
    writeFileSync(join(profilesDir, 'cloud-test.json'), JSON.stringify(cloudProfile));
    const cloudProfileHash = sha(cloudProfile);

    const ledgerPath = join(ledgerDir, 'ledger.json');
    writeFileSync(
      ledgerPath,
      JSON.stringify({
        schemaVersion: 2,
        entries: [
          // aurora:27b matched by modelDigest: 3 passed, 1 failed across 2 packs (old failed superseded by newer passed)
          {
            pack: 'pack-a',
            case: 'c1',
            profileHash: 'p1',
            status: 'failed',
            finished: '2026-11-28T00:00:00.000Z',
            modelDigest: digestAurora,
          },
          {
            pack: 'pack-a',
            case: 'c1',
            profileHash: 'p2',
            status: 'passed',
            finished: '2026-11-30T00:00:00.000Z',
            modelDigest: digestAurora,
          },
          {
            pack: 'pack-a',
            case: 'c2',
            profileHash: 'p2',
            status: 'passed',
            finished: '2026-11-30T00:01:00.000Z',
            modelDigest: digestAurora,
          },
          {
            pack: 'pack-b',
            case: 'c3',
            profileHash: 'p2',
            status: 'failed',
            finished: '2026-11-30T00:02:00.000Z',
            modelDigest: digestAurora,
          },
          {
            pack: 'pack-b',
            case: 'c4',
            profileHash: 'p2',
            status: 'passed',
            finished: '2026-11-30T00:03:00.000Z',
            modelDigest: digestAurora,
          },
          {
            pack: 'pack-b',
            case: 'c5',
            profileHash: 'p2',
            status: 'not-run',
            finished: '2026-11-30T00:04:00.000Z',
            modelDigest: digestAurora,
          },
          // cloud-orbit-1 matched by profileHash: 2 passed, 0 failed across 1 pack
          {
            pack: 'pack-a',
            case: 'c1',
            profileHash: cloudProfileHash,
            status: 'passed',
            finished: '2026-11-30T01:00:00.000Z',
            modelDigest: null,
          },
          {
            pack: 'pack-a',
            case: 'c2',
            profileHash: cloudProfileHash,
            status: 'passed',
            finished: '2026-11-30T01:01:00.000Z',
            modelDigest: null,
          },
        ],
      }),
    );

    writeFileSync(
      join(home, 'config.json'),
      JSON.stringify({
        models: {
          local: { baseUrl: ollamaUrl + '/v1', model: 'aurora:27b' },
          cloud: { provider: 'anthropic', enabled: true, model: 'cloud-orbit-1' },
          roles: {
            misato: { route: 'local', model: 'aurora:27b' },
            casper: { model: 'prism-vl:12b' },
            consultant: { model: 'northstar-coder:14b' },
          },
          categories: {
            'aurora:27b': 'coding',
          },
        },
      }),
    );
    writeFileSync(join(home, 'anthropic-key'), 'sk-ant-test-secret-never-returned\n', { mode: 0o600 });

    const prevLedger = process.env.NERV_GAUNTLET_LEDGER;
    process.env.NERV_GAUNTLET_LEDGER = ledgerPath;
    const runtime = new Runtime(join(home, 'nerv.sqlite'), undefined, home);
    const token = 'c'.repeat(32);
    const server = makeServer(runtime, token);
    await new Promise<void>((d) => server.listen(0, '127.0.0.1', d));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    try {
      await runtime.ready();
      assert.equal((await fetch(base + '/api/models/catalogue')).status, 401);

      const res = await fetch(base + '/api/models/catalogue', {
        headers: { Authorization: 'Bearer ' + token },
      });
      assert.equal(res.status, 200);
      const text = await res.text();
      assert.ok(!text.includes('sk-ant-test-secret'), 'cloud key must never appear in catalogue response');
      const body = JSON.parse(text) as Awaited<ReturnType<typeof buildModelCatalogue>>;

      assert.equal(body.ollama.reachable, true);
      assert.deepEqual(body.cloud, { enabled: true, model: 'cloud-orbit-1', hasKey: true });
      // F-154-T03 changed the requirement: the consultant's route is shown per role (local by default).
      assert.deepEqual(body.roles, {
        misato: { route: 'local', model: 'aurora:27b' },
        casper: { model: 'prism-vl:12b' },
        consultant: { route: 'local', model: 'northstar-coder:14b' },
      });

      const byName = new Map(body.models.map((m) => [m.name, m]));
      const aurora = byName.get('aurora:27b')!;
      assert.equal(aurora.route, 'local');
      assert.equal(aurora.category, 'coding');
      assert.equal(aurora.categorySource, 'override');
      assert.equal(aurora.parameters, '27B');
      assert.deepEqual(aurora.capabilities, ['completion', 'tools', 'thinking']);
      assert.deepEqual(aurora.strength, { passRate: 0.75, passed: 3, total: 4, packs: 2 });

      const coder = byName.get('northstar-coder:14b')!;
      assert.equal(coder.category, 'coding');
      assert.equal(coder.categorySource, 'inferred');
      assert.deepEqual(coder.capabilities, [], 'missing /api/show falls back to empty capabilities');
      assert.equal(coder.strength, null);

      const vision = byName.get('prism-vl:12b')!;
      assert.equal(vision.category, 'vision');
      assert.deepEqual(vision.capabilities, ['completion', 'vision', 'tools']);

      const embed = byName.get('vector-mini:latest')!;
      assert.equal(embed.category, 'embedding');
      assert.deepEqual(embed.capabilities, ['embedding']);

      const cloud = byName.get('cloud-orbit-1')!;
      assert.equal(cloud.route, 'cloud');
      assert.equal(cloud.category, 'general');
      assert.deepEqual(cloud.strength, { passRate: 1, passed: 2, total: 2, packs: 1 });
    } finally {
      if (prevLedger === undefined) delete process.env.NERV_GAUNTLET_LEDGER;
      else process.env.NERV_GAUNTLET_LEDGER = prevLedger;
      await new Promise((d) => {
        server.close(d);
        server.closeAllConnections();
      });
      await new Promise((d) => {
        ollama.close(d);
        ollama.closeAllConnections();
      });
      await runtime.close();
      rmSync(home, { recursive: true, force: true });
    }
  },
);

test('F-155-T02: readLedgerRows attributes ledger entries to profile model names for the pilot proposal', () => {
  const home = mkdtempSync(join(tmpdir(), 'nerv-rows-'));
  const ledgerDir = join(home, 'gauntlet');
  const profilesDir = join(ledgerDir, 'profiles');
  mkdirSync(profilesDir, { recursive: true });
  const profile = { schemaVersion: 1, id: 'g26', model: 'gemma4:26b' };
  writeFileSync(join(profilesDir, 'g26.json'), JSON.stringify(profile));
  const profileHash = sha(profile);
  const ledgerPath = join(ledgerDir, 'ledger.json');
  writeFileSync(
    ledgerPath,
    JSON.stringify({
      schemaVersion: 2,
      entries: [
        {
          pack: 'coding',
          case: 'c1',
          profileHash,
          status: 'passed',
          finished: '2026-11-29T00:00:00.000Z',
          modelDigest: null,
        },
        {
          pack: 'coding',
          case: 'c2',
          profileHash,
          status: 'failed',
          finished: '2026-11-29T00:01:00.000Z',
          modelDigest: null,
        },
        {
          pack: 'coding',
          case: 'c3',
          profileHash: 'unknown',
          status: 'passed',
          finished: '2026-11-29T00:02:00.000Z',
          modelDigest: null,
        },
        {
          pack: 'coding',
          case: 'c4',
          profileHash,
          status: 'not-run',
          finished: '2026-11-29T00:03:00.000Z',
          modelDigest: null,
        },
      ],
    }),
  );
  assert.deepEqual(readLedgerRows(ledgerPath, profilesDir), [
    { pack: 'coding', status: 'passed', finished: '2026-11-29T00:00:00.000Z', model: 'gemma4:26b' },
    { pack: 'coding', status: 'failed', finished: '2026-11-29T00:01:00.000Z', model: 'gemma4:26b' },
  ]);
  rmSync(home, { recursive: true, force: true });
});

test('F-155-T13: a case two models ran is a row for each: a later run of one model hides nothing of the other', () => {
  const home = mkdtempSync(join(tmpdir(), 'nerv-rows-two-'));
  try {
    const profilesDir = join(home, 'profiles');
    mkdirSync(profilesDir, { recursive: true });
    const first = { schemaVersion: 1, id: 'a', model: 'first:26b' };
    const second = { schemaVersion: 1, id: 'b', model: 'second:27b' };
    writeFileSync(join(profilesDir, 'a.json'), JSON.stringify(first));
    writeFileSync(join(profilesDir, 'b.json'), JSON.stringify(second));
    const entry = (profile: object, status: string, finished: string) => ({
      pack: 'printer',
      case: 'c1',
      profileHash: sha(profile),
      status,
      finished,
    });
    const ledgerPath = join(home, 'ledger.json');
    writeFileSync(
      ledgerPath,
      JSON.stringify({
        schemaVersion: 2,
        entries: [
          entry(first, 'failed', '2026-11-28T00:00:00.000Z'),
          entry(first, 'passed', '2026-11-29T00:00:00.000Z'),
          entry(second, 'failed', '2026-11-30T00:00:00.000Z'),
        ],
      }),
    );
    assert.deepEqual(readLedgerRows(ledgerPath, profilesDir), [
      { pack: 'printer', status: 'passed', finished: '2026-11-29T00:00:00.000Z', model: 'first:26b' },
      { pack: 'printer', status: 'failed', finished: '2026-11-30T00:00:00.000Z', model: 'second:27b' },
    ]);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
