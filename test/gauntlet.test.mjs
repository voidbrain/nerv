// @ts-check
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import {
  mkdtempSync,
  realpathSync,
  writeFileSync,
  readFileSync,
  rmSync,
  existsSync,
  readdirSync,
  mkdirSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { spawnSync, spawn } from 'node:child_process';
import {
  validatePack,
  validateRegistry,
  validateLimits,
  run,
  validateReport,
  assess,
  hash,
} from '@voidbrain/gauntlet-protocol';
import { normalize } from '../tools/gauntlet-adapter.mjs';
import { main, systemSourceKey, systemPacks, pending } from '../tools/gauntlet.mjs';
import { readSuite, sourceInputs } from '../tools/evaluate.mjs';
import { MODEL_TIMEOUT_MS } from '../src/model.ts';
import { watchSharedBuild } from './fixtures/shared-build.mjs';
import { failedCases } from './fixtures/gauntlet-failures.mjs';

/** A pack the pinned Gauntlet release ships; the tests below name only packs it has. @typedef {ReturnType<typeof import('../tools/gauntlet.mjs').commonPacks>[number]} CommonPack */

// B-153: the Gauntlet tests that take a second or more on an idle Mac carry their own limit, so a loaded host (load
// average 40-50 makes them 4x slower) does not time them out under the suite's per-test default.
const SLOW_HOST = { timeout: 120_000 };
const suite = readSuite();
function native(overrides = {}) {
  return {
    schemaVersion: 1,
    mode: 'scripted-control-flow',
    suite: suite.id,
    sourceStable: true,
    complete: false,
    selection: { groups: ['policy'], notRunGroups: suite.groups.filter((g) => g.id !== 'policy').map((g) => g.id) },
    revision: { inputs: { 'src/policy.ts': 'neutral-fixture' } },
    results: [
      {
        id: 'policy',
        iteration: 1,
        status: 'passed',
        exitCode: 0,
        error: null,
        counts: { tests: 90, passed: 90, failed: 0, skipped: 0 },
      },
    ],
    ...overrides,
  };
}
test('NERV owns seven group adapters and keeps costly groups explicit', async () => {
  const { readSystemPackWithInputs } = await import('../tools/gauntlet.mjs');
  const pack = readSystemPackWithInputs().pack;
  assert.deepEqual(
    pack.cases.map((c) => c.id),
    suite.groups.map((g) => g.id),
  );
  const registry = validateRegistry(
    JSON.parse(readFileSync('evals/gauntlet/runners.json', 'utf8')),
    resolve('evals/gauntlet'),
  );
  for (const c of pack.cases) {
    assert.equal(c.layer, 'system');
    assert.equal(registry.runners[/** @type {string} */ (c.runner)].allowModels, c.layer !== 'system');
  }
  assert.deepEqual(registry.runners['scripted-agent'].layers, ['end-to-end']);
  assert.equal(registry.runners['scripted-agent'].allowModels, false);
  const plan = await main(['plan']);
  assert.equal(plan.modelCallsAuthorized, false);
  assert.equal(plan.cases.find((c) => c.id === 'stress').eligible, false);
  assert.equal(plan.cases.find((c) => c.id === 'browser').eligible, false);
  await assert.rejects(main(['run', '--only=policy', '--out=/private/tmp/never-gauntlet.json']));
  await assert.rejects(main(['plan', '--only=unknown']));
});
test('selected native group completeness differs from full-suite coverage', () => {
  const evidence = normalize(native(), 'policy');
  assert.equal(evidence.complete, true);
  assert.equal(evidence.results[0].status, 'passed');
  assert.equal(evidence.results[0].checks, 90);
  assert.equal(evidence.fixtureHash.length, 64);
  assert.throws(() => normalize(native({ selection: { groups: ['ledger'] } }), 'policy'));
  assert.throws(() => normalize(native({ results: [] }), 'policy'));
  assert.equal(normalize(native({ sourceStable: false }), 'policy').results[0].status, 'failed');
  const failed = native();
  failed.results[0].counts.failed = 1;
  failed.results[0].counts.passed = 89;
  assert.equal(normalize(failed, 'policy').results[0].status, 'failed');
  const skipped = native();
  skipped.results[0].counts.skipped = 1;
  skipped.results[0].counts.passed = 89;
  assert.equal(normalize(skipped, 'policy').complete, false);
});
test('Gauntlet package consumes actual NERV normalization across its registered process boundary', async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'nerv-gauntlet-'));
  try {
    const evidence = normalize(native(), 'policy');
    const input = join(root, 'native-normalized.json');
    writeFileSync(input, JSON.stringify(evidence));
    const fixture = join(root, 'copy.mjs');
    writeFileSync(fixture, "import {copyFileSync} from 'node:fs';copyFileSync(process.argv[2],process.argv[3]);");
    const pack = validatePack({
      schemaVersion: 1,
      id: 'nerv-normalization-fixture',
      version: '1.0.0',
      cases: [
        {
          id: 'policy',
          runner: 'normalized',
          layer: 'system',
          split: 'regression',
          capabilities: ['effects'],
          critical: true,
          expensive: false,
        },
      ],
    });
    const registry = validateRegistry(
      {
        schemaVersion: 1,
        runners: {
          normalized: {
            command: 'node',
            args: [fixture, input, '{report}'],
            cwd: root,
            layers: ['system'],
            allowModels: false,
          },
        },
      },
      root,
    );
    const limits = validateLimits(JSON.parse(readFileSync('evals/gauntlet/limits.json', 'utf8')));
    const report = await run(pack, null, limits, { execute: true, registry });
    validateReport(report);
    if (process.platform === 'win32') {
      assert.equal(report.results[0].status, 'error');
      assert.equal(report.passed, false);
    } else {
      assert.equal(report.passed, true);
      assert.equal(report.results[0].adapterHash, hash(evidence));
    }
    assert.equal(
      assess(report, { capabilities: ['effects'], minimumCases: 1, minimumHoldout: 1, minimumPassRate: 1 }).eligible,
      false,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
test('NERV CLI default is a non-executing plan and model execution needs separate opt-in', () => {
  const cli = spawnSync(process.execPath, ['tools/gauntlet.mjs'], { encoding: 'utf8' });
  assert.equal(cli.status, 0, cli.stderr);
  assert.equal(JSON.parse(cli.stdout).promotion, false);
  const output = join(realpathSync(tmpdir()), 'nerv-gauntlet-no-execute-' + process.pid + '.json');
  const result = spawnSync(process.execPath, ['tools/gauntlet.mjs', 'run', '--out=' + output], { encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.equal(existsSync(output), false);
});

test(
  'owner cancellation reaches inherited native runner and its descendants',
  { skip: process.platform === 'win32', timeout: 15000 },
  async () => {
    const root = mkdtempSync(join(realpathSync(tmpdir()), 'nerv-gauntlet-cancel-')),
      pids = join(root, 'pids.json'),
      output = join(root, 'report.json');
    let owned = [];
    // B-259: the runner creates its pid file empty and fills it 300 ms later, as a loaded host can: the test must wait
    // for the content, not for the file.
    const nativeScript =
      "const {spawn}=require('node:child_process');const {openSync,writeSync}=require('node:fs');const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});const fd=openSync(" +
      JSON.stringify(pids) +
      ",'w');setTimeout(()=>writeSync(fd,JSON.stringify([process.ppid,process.pid,child.pid])),300);setInterval(()=>{},1000);";
    const adapter = join(root, 'adapter.mjs');
    writeFileSync(
      adapter,
      'import {runProcess} from ' +
        JSON.stringify(pathToFileURL(resolve('tools/evaluate.mjs')).href) +
        ";await runProcess(['-e'," +
        JSON.stringify(nativeScript) +
        '],{timeoutMs:30000,supervised:true});',
    );
    const config = {
      schemaVersion: 1,
      runners: { native: { command: 'node', args: [adapter], cwd: root, layers: ['system'], allowModels: false } },
    };
    const cases = ['active', 'later'].map((id) => ({
      id,
      runner: 'native',
      layer: 'system',
      split: 'regression',
      capabilities: ['fixture'],
      critical: true,
      expensive: false,
    }));
    const owner = join(root, 'owner.mjs');
    writeFileSync(
      owner,
      'import {run,defaults,validateRegistry} from ' +
        JSON.stringify(pathToFileURL(resolve('node_modules/@voidbrain/gauntlet-protocol/dist/index.js')).href) +
        ";import {writeFileSync} from 'node:fs';const report=await run(" +
        JSON.stringify({ schemaVersion: 1, id: 'native-supervision', version: '1.0.0', cases }) +
        ',null,{...defaults,caseMs:30000},{execute:true,registry:validateRegistry(' +
        JSON.stringify(config) +
        ',' +
        JSON.stringify(root) +
        ')});writeFileSync(' +
        JSON.stringify(output) +
        ',JSON.stringify(report));',
    );
    const child = spawn(process.execPath, [owner], { stdio: 'ignore' });
    const closed = new Promise((done) => child.once('close', done));
    const alive = (pid) => {
      try {
        process.kill(pid, 0);
        return (
          process.platform !== 'linux' ||
          !readFileSync('/proc/' + pid + '/stat', 'utf8')
            .split(') ')[1]
            .startsWith('Z')
        );
      } catch (e) {
        if (['ESRCH', 'ENOENT'].includes(e.code)) return false;
        throw e;
      }
    };
    try {
      // B-259: until the pid file holds its list: a file that exists may still be empty or half written.
      const until = Date.now() + 5000;
      const written = () => {
        try {
          return JSON.parse(readFileSync(pids, 'utf8'));
        } catch {
          return undefined;
        }
      };
      while (!written() && Date.now() < until) await delay(10);
      owned = written();
      assert.ok(Array.isArray(owned), 'the runner wrote its pid file');
      child.kill('SIGTERM');
      await Promise.race([
        closed,
        delay(5000, {}, { ref: false }).then(() => {
          throw Error('Owner failed to cancel');
        }),
      ]);
      const reap = Date.now() + 3000;
      while (owned.some(alive) && Date.now() < reap) await delay(10);
      assert.deepEqual(owned.filter(alive), []);
      const report = JSON.parse(readFileSync(output, 'utf8'));
      assert.equal(report.results[1].status, 'not-run');
      assert.equal(report.complete, false);
    } finally {
      child.kill('SIGTERM');
      if (owned.some(alive))
        try {
          process.kill(-owned[0], 'SIGKILL');
        } catch {}
      rmSync(root, { recursive: true, force: true });
    }
  },
);

test('pinned Gauntlet artifact matches reviewed source provenance and installed version', () => {
  const manifest = JSON.parse(readFileSync('vendor/gauntlet-protocol.json', 'utf8'));
  assert.match(manifest.sourceCommit, /^[a-f0-9]{40}$/);
  assert.equal(
    manifest.sha256,
    createHash('sha256')
      .update(readFileSync(join('vendor', manifest.artifact)))
      .digest('hex'),
  );
  const installed = JSON.parse(readFileSync('node_modules/@voidbrain/gauntlet-protocol/package.json', 'utf8'));
  assert.equal(installed.version, manifest.version);
  assert.equal(installed.name, manifest.name);
});
test('generated index joins common model cases and NERV system cases with truthful area coverage', async () => {
  const { testIndex } = await import('../tools/gauntlet.mjs');
  const current = readFileSync('docs/test-capability-index.md', 'utf8');
  assert.equal(current, testIndex());
  assert.match(current, /neutral-smoke@1\.1\.0 \/ exact-json/);
  assert.match(current, /nerv-system-flows@1\.3\.0 \/ policy/);
  // F-120-T03: the 0.10/0.11 domain packs map the math, coding, embedded, code-review and cad-3d areas.
  // F-120-T12 (owner "gauntlet 0.12: ok", 2026-12-15): 0.12.0 adds aero-design (math 16, cad-3d 21 with cad-3d 1.1.0)
  // and image-generation (audio-video 6).
  assert.match(current, /math: 16 mapped cases/);
  assert.match(current, /cad-3d: 21 mapped cases/);
  assert.match(current, /audio-video: 6 mapped cases/);
  assert.equal((await main(['index', '--check'])).indexCurrent, true);
});
test('NERV model command reuses common exact evidence without repeating generation or pretending telemetry is fresh', async () => {
  const { executeWithEvidence, readEvidence } = await import('@voidbrain/gauntlet-protocol');
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'nerv-model-cache-'));
  try {
    const pack = JSON.parse(readFileSync('node_modules/@voidbrain/gauntlet-protocol/examples/smoke-v1.json', 'utf8'));
    let calls = 0,
      resident = false;
    const model = 'gemma4:12b';
    const fetcher = async (url, init) => {
      const path = new URL(String(url)).pathname;
      let value;
      if (path === '/api/version') value = { version: 'neutral-test-runtime' };
      else if (path === '/api/show') value = { details: { quantization_level: 'Q4_K_M' }, capabilities: ['thinking'] };
      else if (path === '/api/tags') value = { models: [{ name: model, size: 100, digest: 'a'.repeat(64) }] };
      else if (path === '/api/ps') value = { models: resident ? [{ name: model, size_vram: 128 }] : [] };
      else if (path === '/api/generate') {
        resident = false;
        value = { done: true, done_reason: 'unload' };
      } else if (path === '/api/chat') {
        const body = JSON.parse(init.body);
        assert.equal(Object.hasOwn(body, 'expected'), false);
        assert.equal(body.options.num_ctx, 8192);
        assert.equal(body.options.seed, 42);
        assert.equal(body.think, true);
        const answer = JSON.stringify(pack.cases[calls++].expected.value);
        resident = true;
        return new Response(
          [
            { model, message: { content: answer }, done: false },
            {
              model,
              message: { content: '' },
              done: true,
              eval_count: 3,
              prompt_eval_count: 10,
              load_duration: 1000000,
              prompt_eval_duration: 1000000,
              eval_duration: 1000000,
              total_duration: 3000000,
            },
          ]
            .map((x) => JSON.stringify(x))
            .join('\n') + '\n',
        );
      } else throw Error('Unexpected fixture endpoint');
      return new Response(JSON.stringify(value));
    };
    const services = {
      execute: (pack, profile, limits, options) => {
        assert.equal(options.sourceKey, undefined, 'Common model evidence has no NERV source dependency');
        assert.equal(options.telemetry, true);
        return executeWithEvidence(pack, profile, limits, {
          ...options,
          fetch: fetcher,
          environmentKey: 'neutral-nerv-cache-fixture',
        });
      },
    };
    const args = [
      'model-run',
      '--profile=node_modules/@voidbrain/gauntlet-protocol/examples/profiles/gemma4-12b.json',
      '--execute',
      '--allow-models',
      '--cache-dir=' + join(root, 'cache'),
    ];
    const first = await main([...args, '--out=' + join(root, 'one.json')], services);
    assert.equal(first.passed, true);
    assert.equal(first.kind, 'executed');
    assert.equal(calls, 10);
    const second = await main([...args, '--out=' + join(root, 'two.json')], services);
    assert.equal(second.kind, 'reused');
    assert.equal(second.performanceMeasuredNow, false);
    assert.equal(second.originalFinished, first.originalFinished);
    assert.equal(calls, 10);
    assert.equal(readEvidence(join(root, 'two.json')).id, first.reportId);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test(
  'NERV consumes shared machine/scenario contracts and common evidence across consumer boundaries',
  SLOW_HOST,
  async () => {
    const { inspectMachine, executeWithEvidence } = await import('@voidbrain/gauntlet-protocol');
    const root = mkdtempSync(join(realpathSync(tmpdir()), 'nerv-environment-'));
    try {
      const machine = join(root, 'machine.json');
      writeFileSync(machine, JSON.stringify(inspectMachine('neutral-host')));
      const profilePath = 'node_modules/@voidbrain/gauntlet-protocol/examples/profiles/gemma4-12b.json';
      const minimal = 'node_modules/@voidbrain/gauntlet-protocol/examples/scenarios/minimal-load.json';
      const moderate = 'node_modules/@voidbrain/gauntlet-protocol/examples/scenarios/moderate-load.json';
      const pack = JSON.parse(readFileSync('node_modules/@voidbrain/gauntlet-protocol/examples/smoke-v1.json', 'utf8'));
      let calls = 0,
        requests = 0,
        invocations = 0,
        /** @type {any} the options the double below last passed on to executeWithEvidence */
        lastOptions;
      const fetcher = async (url, init) => {
        requests++;
        const path = new URL(String(url)).pathname;
        let value;
        if (path === '/api/version') value = { version: 'neutral-runtime' };
        else if (path === '/api/show')
          value = { details: { quantization_level: 'Q4_K_M' }, capabilities: ['thinking'] };
        else if (path === '/api/tags') value = { models: [{ name: 'gemma4:12b', size: 100, digest: 'a'.repeat(64) }] };
        else if (path === '/api/ps') value = { models: [] };
        else if (path === '/api/generate') value = { done: true, done_reason: 'unload' };
        else if (path === '/api/chat') {
          const body = JSON.parse(init.body);
          assert.equal(body.stream, true);
          const answer = JSON.stringify(pack.cases[calls++ % pack.cases.length].expected.value);
          return new Response(
            [
              { model: 'gemma4:12b', message: { content: answer }, done: false },
              { model: 'gemma4:12b', message: { content: '' }, done: true, eval_count: 3, prompt_eval_count: 10 },
            ]
              .map((x) => JSON.stringify(x))
              .join('\n') + '\n',
          );
        } else throw Error('Unexpected fixture endpoint');
        return new Response(JSON.stringify(value));
      };
      const services = {
        execute: (selected, profile, limits, options) => {
          invocations++;
          assert.equal(options.sourceKey, undefined);
          lastOptions = { ...options, fetch: fetcher, environmentKey: 'neutral-environment-cache' };
          return executeWithEvidence(selected, profile, limits, lastOptions);
        },
      };
      const base = ['--profile=' + profilePath, '--machine-profile=' + machine];
      const planned = await main(['model-plan', ...base, '--scenario=' + minimal]);
      assert.equal(planned.environment.scenario.load, 'minimal');
      assert.equal(planned.environmentVerified, false);
      assert.equal(requests, 0);
      const args = [
        'model-run',
        ...base,
        '--scenario=' + minimal,
        '--execute',
        '--allow-models',
        '--cache-dir=' + join(root, 'cache'),
      ];
      await assert.rejects(main([...args, '--out=' + join(root, 'denied.json')], services), /confirmation/);
      assert.equal(invocations, 0);
      assert.equal(requests, 0);
      const first = await main([...args, '--confirm-scenario', '--out=' + join(root, 'nerv.json')], services);
      assert.equal(first.passed, true, failedCases(join(root, 'nerv.json')));
      assert.equal(calls, 10);
      // Deliberate change, owner decision 2026-11-27 (F-120-T19): NERV runs a model case for MODEL_TIMEOUT_MS, so another
      // consumer reuses its evidence under the same limits, no longer under the release's plain day limits.
      const commonProfile = JSON.parse(readFileSync(profilePath, 'utf8')),
        limits = {
          ...JSON.parse(readFileSync('node_modules/@voidbrain/gauntlet-protocol/examples/limits-day.json', 'utf8')),
          caseMs: MODEL_TIMEOUT_MS,
        };
      const otherConsumer = await executeWithEvidence(pack, commonProfile, limits, {
        ...lastOptions,
        output: join(root, 'other-consumer.json'),
      });
      assert.equal(otherConsumer.kind, 'reused');
      assert.equal(otherConsumer.performanceMeasuredNow, false);
      assert.equal(otherConsumer.report.id, first.reportId);
      assert.equal(calls, 10);
      const changed = await main(
        [
          'model-run',
          ...base,
          '--scenario=' + moderate,
          '--execute',
          '--allow-models',
          '--confirm-scenario',
          '--cache-dir=' + join(root, 'cache'),
          '--out=' + join(root, 'moderate.json'),
        ],
        services,
      );
      assert.equal(changed.kind, 'executed');
      assert.equal(calls, 20);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

test('NERV selected diagnostics join the released private capture and report-bound inspector without changing grades', async () => {
  const { executeWithEvidence, readEvidence } = await import('@voidbrain/gauntlet-protocol');
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'nerv-private-diagnostic-'));
  let calls = 0;
  try {
    const model = 'gemma4:12b',
      fetcher = async (url, init) => {
        const path = new URL(String(url)).pathname;
        let value;
        if (path === '/api/version') value = { version: 'neutral-runtime-v04' };
        else if (path === '/api/show')
          value = { details: { quantization_level: 'Q4_K_M' }, capabilities: ['thinking'] };
        else if (path === '/api/tags') value = { models: [{ name: model, size: 100, digest: 'b'.repeat(64) }] };
        else if (path === '/api/ps') value = { models: [] };
        else if (path === '/api/generate') value = { done: true, done_reason: 'unload' };
        else if (path === '/api/chat') {
          calls++;
          const body = JSON.parse(init.body);
          assert.equal(body.options.num_ctx, 8192);
          assert.equal(body.options.num_predict, 2048);
          assert.equal(body.options.seed, 42);
          assert.equal(body.think, true);
          assert.equal(Object.hasOwn(body, 'expected'), false);
          return new Response(
            [
              { model, message: { content: 'PRIVATE_INVALID_NERV_REPLY' }, done: false },
              {
                model,
                message: { content: '' },
                done: true,
                eval_count: 2,
                prompt_eval_count: 10,
                eval_duration: 1000000,
              },
            ]
              .map((x) => JSON.stringify(x))
              .join('\n') + '\n',
          );
        } else throw Error('Unexpected fixture endpoint');
        return new Response(JSON.stringify(value));
      };
    const services = {
      execute: (pack, profile, limits, options) => {
        assert.equal(options.sourceKey, undefined);
        assert.equal(options.captureFailures, join(root, 'failures'));
        assert.equal(pack.id, 'neutral-smoke:selected');
        return executeWithEvidence(pack, profile, limits, { ...options, fetch: fetcher });
      },
    };
    const args = [
      'model-run',
      '--profile=node_modules/@voidbrain/gauntlet-protocol/examples/profiles/gemma4-12b.json',
      '--limits=node_modules/@voidbrain/gauntlet-protocol/examples/limits-diagnostic.json',
      '--only=change-mind,tool-choice,missing-input',
      '--execute',
      '--allow-models',
      '--capture-failures=' + join(root, 'failures'),
      '--cache-dir=' + join(root, 'cache'),
    ];
    await assert.rejects(main([...args, '--out=' + join(root, 'no-fresh.json')], services), /fresh/);
    assert.equal(calls, 0);
    if (process.platform === 'win32') {
      await assert.rejects(
        main([...args, '--fresh', '--out=' + join(root, 'unsupported.json')], services),
        /unavailable on Windows/,
      );
      assert.equal(calls, 0);
      return;
    }
    const out = join(root, 'report.json'),
      result = await main([...args, '--fresh', '--out=' + out], services);
    assert.equal(result.passed, false);
    assert.equal(result.complete, true);
    assert.equal(calls, 3);
    const report = readEvidence(out);
    assert.equal(report.caseCount, 3);
    assert.equal(report.diagnostics?.failureCaptures, true);
    assert.ok(report.results.every((r) => r.status === 'failed' && r.reason === 'Invalid structured output'));
    assert.equal(readFileSync(out, 'utf8').includes('PRIVATE_INVALID_NERV_REPLY'), false);
    const inspection = await main(['inspect-failures', '--directory=' + join(root, 'failures'), '--report=' + out]);
    assert.equal(inspection.private, true);
    assert.equal(inspection.untrusted, true);
    assert.equal(inspection.failures.length, 3);
    assert.ok(inspection.failures.every((r) => r.response === 'PRIVATE_INVALID_NERV_REPLY'));
    await assert.rejects(main(['inspect-failures', '--directory=' + join(root, 'failures')]), /report/);
    await assert.rejects(
      main([
        'model-plan',
        '--profile=node_modules/@voidbrain/gauntlet-protocol/examples/profiles/gemma4-12b.json',
        '--only=missing-input,missing-input',
      ]),
      /duplicate/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('NERV schema mode reaches released Ollama adapter and preserves semantic failures', async () => {
  const { executeWithEvidence, readEvidence } = await import('@voidbrain/gauntlet-protocol');
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'nerv-schema-'));
  let calls = 0;
  try {
    const model = 'gemma4:12b',
      fetcher = async (url, init) => {
        const path = new URL(String(url)).pathname;
        let value;
        if (path === '/api/version') value = { version: 'neutral' };
        else if (path === '/api/show')
          value = { details: { quantization_level: 'Q4_K_M' }, capabilities: ['thinking'] };
        else if (path === '/api/tags') value = { models: [{ name: model, size: 100, digest: 'b'.repeat(64) }] };
        else if (path === '/api/ps') value = { models: [] };
        else if (path === '/api/generate') value = { done: true };
        else if (path === '/api/chat') {
          calls++;
          const body = JSON.parse(init.body);
          assert.deepEqual(body.format, {
            type: 'object',
            properties: { action: { type: 'string' } },
            required: ['action'],
            additionalProperties: false,
          });
          assert.equal(JSON.stringify(body.format).includes('cancel'), false);
          return new Response(
            [
              { model, message: { content: '{"action":"incorrect"}' }, done: false },
              { model, message: { content: '' }, done: true, eval_count: 2, eval_duration: 1000000 },
            ]
              .map((x) => JSON.stringify(x))
              .join('\n') + '\n',
          );
        } else throw Error('unexpected');
        return new Response(JSON.stringify(value));
      };
    const profile = '--profile=node_modules/@voidbrain/gauntlet-protocol/examples/profiles/gemma4-12b.json';
    const planned = await main(['model-plan', profile, '--format=schema', '--only=change-mind']);
    assert.equal(planned.pack, 'neutral-smoke-schema:selected');
    assert.equal(planned.cases[0].responseFormat, 'schema');
    assert.equal(calls, 0);
    await assert.rejects(main(['model-plan', profile, '--format=invalid']), /format/);
    const out = join(root, 'report.json');
    const result = await main(
      [
        'model-run',
        profile,
        '--format=schema',
        '--only=change-mind',
        '--execute',
        '--allow-models',
        '--fresh',
        '--out=' + out,
        '--cache-dir=' + join(root, 'cache'),
      ],
      { execute: (p, m, l, o) => executeWithEvidence(p, m, l, { ...o, fetch: fetcher }) },
    );
    assert.equal(calls, 1);
    assert.equal(result.passed, false);
    assert.equal(readEvidence(out).results[0].status, 'failed');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
test('NERV compare command joins released 0.5 comparison: baseline, mismatch reasons and no promotion across two saved reports', async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'nerv-gauntlet-compare-'));
  try {
    const input = join(root, 'native-normalized.json');
    writeFileSync(input, JSON.stringify(normalize(native(), 'policy')));
    const fixture = join(root, 'copy.mjs');
    writeFileSync(fixture, "import {copyFileSync} from 'node:fs';copyFileSync(process.argv[2],process.argv[3]);");
    const pack = validatePack({
      schemaVersion: 1,
      id: 'nerv-comparison-fixture',
      version: '1.0.0',
      cases: [
        {
          id: 'policy',
          runner: 'normalized',
          layer: 'system',
          split: 'regression',
          capabilities: ['effects'],
          critical: true,
          expensive: false,
        },
      ],
    });
    const registry = validateRegistry(
      {
        schemaVersion: 1,
        runners: {
          normalized: {
            command: 'node',
            args: [fixture, input, '{report}'],
            cwd: root,
            layers: ['system'],
            allowModels: false,
          },
        },
      },
      root,
    );
    const limits = validateLimits(JSON.parse(readFileSync('evals/gauntlet/limits.json', 'utf8')));
    const paths = [];
    for (const name of ['first', 'second']) {
      const report = await run(pack, null, limits, { execute: true, registry });
      const path = join(root, name + '.json');
      writeFileSync(path, JSON.stringify(report), { mode: 0o600 });
      paths.push(path);
    }
    const compared = await main(['compare', '--reports=' + paths.join(',')]);
    assert.equal(compared.length, 2);
    assert.deepEqual(
      compared.map((c) => c.baseline),
      [true, false],
    );
    assert.deepEqual(
      compared.map((c) => c.mismatchReasons),
      [[], []],
    );
    assert.ok(
      compared.every(
        (c) =>
          c.comparableToFirst &&
          c.automaticPromotion === false &&
          c.contract.pack === 'nerv-comparison-fixture' &&
          c.tokenCoverage.cacheMeasured === false,
      ),
    );
    const status = process.platform === 'win32' ? 'error' : 'passed';
    assert.ok(compared.every((c) => c.counts[status] === 1 && c.results[0].id === 'policy'));
    assert.notEqual(compared[0].id, compared[1].id);
    await assert.rejects(
      main(['compare', '--reports=' + paths[0]]),
      /2–64/,
      'one report is not a comparison since 0.5',
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// F-074-T06..T08: every common pack, the run ledger, pending cases and the root command.
test('every pack the pinned Gauntlet release ships is consumed unless excluded with a reason', async () => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'nerv-gauntlet-packs-'));
  const examples = 'node_modules/@voidbrain/gauntlet-protocol/examples';
  const shipped = readdirSync(examples)
    .filter((f) => f.endsWith('.json'))
    .map((f) => JSON.parse(readFileSync(join(examples, f), 'utf8')))
    .filter((p) => Array.isArray(p.cases))
    .map((p) => p.id)
    .sort();
  try {
    const listed = (await main(['packs'])).packs;
    assert.deepEqual(
      listed
        .filter((p) => p.source === 'common')
        .map((p) => p.id)
        .sort(),
      shipped,
    );
    assert.ok(shipped.includes('general-assistant-expanded'), '0.5.0+ ships the expanded pack');
    // F-120-T09 (owner decision 2026-11-26, "ok to all"): NERV's own model pack nerv-planner joins its system pack.
    // F-172-T01 adds the prompt-injection pack nerv-injection; F-155-T08 the printer pilot's pack nerv-printer.
    // F-126-T10 adds the real-work packs nerv-docs, nerv-review, nerv-fixes and nerv-planning.
    assert.deepEqual(
      listed.filter((p) => p.source === 'nerv').map((p) => p.id),
      [
        'nerv-planner',
        'nerv-chronicle',
        'nerv-injection',
        'nerv-printer',
        'nerv-docs',
        'nerv-review',
        'nerv-fixes',
        'nerv-planning',
        'nerv-system-flows',
      ],
    );
    // The index lists every consumed pack.
    const index = readFileSync('docs/test-capability-index.md', 'utf8');
    for (const id of [...shipped, 'nerv-planner', 'nerv-chronicle', 'nerv-system-flows'])
      assert.match(index, new RegExp(`\\[${id}@`));
    // An exclusion needs a reason and must name a shipped pack.
    const config = (value) => {
      const p = join(dir, `consumption-${Math.random()}.json`);
      writeFileSync(p, JSON.stringify(value));
      return p;
    };
    const withConfig = async (value, fn) => {
      process.env.NERV_GAUNTLET_CONSUMPTION = config(value);
      try {
        return await fn();
      } finally {
        delete process.env.NERV_GAUNTLET_CONSUMPTION;
      }
    };
    await withConfig({ schemaVersion: 1, exclude: { 'neutral-smoke-schema': 'covered by neutral-smoke' } }, async () =>
      assert.equal(
        (await main(['packs'])).packs.some((p) => p.id === 'neutral-smoke-schema'),
        false,
      ),
    );
    await withConfig({ schemaVersion: 1, exclude: { 'neutral-smoke-schema': '' } }, () =>
      assert.rejects(main(['packs']), /needs a reason/),
    );
    await withConfig({ schemaVersion: 1, exclude: { 'no-such-pack': 'gone' } }, () =>
      assert.rejects(main(['packs']), /not in the pinned release/),
    );
    // model commands select any common pack; legacy --format still works.
    const profile = '--profile=node_modules/@voidbrain/gauntlet-protocol/examples/profiles/gemma4-12b.json';
    assert.equal((await main(['model-plan', profile, '--pack=general-assistant-expanded'])).cases.length, 28);
    assert.equal((await main(['model-plan', profile, '--format=schema'])).cases.length, 10);
    await assert.rejects(main(['model-plan', profile, '--pack=unknown']), /Unknown common pack/);
    await assert.rejects(main(['model-plan', profile, '--pack=neutral-smoke', '--format=schema']), /not both/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('B-059: browser case refuses a missing build without writing failed evidence', SLOW_HOST, async (t) => {
  t.after(watchSharedBuild());
  const { caseHash } = await import('@voidbrain/gauntlet-protocol');
  const { readSystemPackWithInputs, systemSourceKey } = await import('../tools/gauntlet.mjs');
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'nerv-gauntlet-b059-'));
  const ledger = join(dir, 'ledger.json');
  const previousLedger = process.env.NERV_GAUNTLET_LEDGER;
  process.env.NERV_GAUNTLET_LEDGER = ledger;
  // B-127: a missing build is a temporary path, never the shared dist/web/browser that browser tests serve.
  const previousBuild = process.env.NERV_GAUNTLET_BROWSER_BUILD;
  process.env.NERV_GAUNTLET_BROWSER_BUILD = join(dir, 'missing-browser-build');
  try {
    const system = readSystemPackWithInputs().pack;
    const inputs = sourceInputs(); // B-444-T14: one reading of the source tree for every entry below.
    writeFileSync(
      ledger,
      JSON.stringify({
        schemaVersion: 2,
        entries: system.cases
          .filter((candidate) => candidate.id !== 'browser')
          .map((candidate) => ({
            pack: system.id,
            packVersion: system.version,
            case: candidate.id,
            caseHash: caseHash(candidate),
            profileHash: null,
            status: 'passed',
            reportHash: 'c'.repeat(64),
            finished: '2026-11-11T00:00:00.000Z',
            modelDigest: null,
            runtimeHash: 'a'.repeat(64),
            scenarioHash: null,
            sourceKey: systemSourceKey(system, candidate.id, inputs),
          })),
      }),
    );
    const executed = [];
    const services = {
      execute: async (pack) => {
        const id = pack.cases[0].id;
        executed.push(id);
        return {
          kind: 'fresh',
          performanceMeasuredNow: false,
          reason: 'fresh',
          report: {
            schemaVersion: 1,
            id: 'neutral-b059-failure',
            pack: pack.id,
            packVersion: pack.version,
            layer: 'system',
            finished: '2026-11-13T18:00:00.000Z',
            passed: false,
            complete: false,
            results: [
              {
                id,
                status: 'failed',
                durationMs: 1,
                checks: 1,
                passed: 0,
                failed: 1,
                skipped: 0,
                adapterHash: 'd'.repeat(64),
              },
            ],
          },
        };
      },
    };

    await assert.rejects(
      main(['run', '--only=browser', '--allow-expensive', '--execute', '--out=' + join(dir, 'run.json')], services),
      /built-browser-assets/,
    );
    const result = await main(['all', '--execute', '--allow-expensive', '--out-dir=' + join(dir, 'out')], services);
    assert.deepEqual(executed, []);
    const systemPlan = result.plan.find((candidate) => candidate.pack === system.id);
    assert.ok(systemPlan?.blocked?.cases.includes('browser'));
    assert.match(JSON.stringify(systemPlan.blocked), /built-browser-assets/);
    const updatedLedger = JSON.parse(readFileSync(ledger, 'utf8'));
    assert.equal(
      updatedLedger.entries.some((entry) => entry.case === 'browser'),
      false,
    );
  } finally {
    if (previousBuild === undefined) delete process.env.NERV_GAUNTLET_BROWSER_BUILD;
    else process.env.NERV_GAUNTLET_BROWSER_BUILD = previousBuild;
    if (previousLedger === undefined) delete process.env.NERV_GAUNTLET_LEDGER;
    else process.env.NERV_GAUNTLET_LEDGER = previousLedger;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('B-059: browser case still executes when the required build exists', async (t) => {
  t.after(watchSharedBuild());
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'nerv-gauntlet-b059-built-'));
  const previousBuild = process.env.NERV_GAUNTLET_BROWSER_BUILD;
  process.env.NERV_GAUNTLET_BROWSER_BUILD = join(dir, 'browser-build');
  let executed = false;
  try {
    mkdirSync(process.env.NERV_GAUNTLET_BROWSER_BUILD);
    const result = await main(
      ['run', '--only=browser', '--allow-expensive', '--execute', '--out=' + join(dir, 'run.json')],
      {
        execute: async (pack) => {
          executed = true;
          return {
            kind: 'fresh',
            performanceMeasuredNow: false,
            reason: 'fresh',
            report: {
              schemaVersion: 1,
              id: 'neutral-b059-pass',
              pack: pack.id,
              packVersion: pack.version,
              layer: 'system',
              finished: '2026-11-13T18:00:00.000Z',
              passed: true,
              complete: true,
              results: [],
            },
          };
        },
      },
    );
    assert.equal(executed, true);
    assert.equal(result.passed, true);
  } finally {
    if (previousBuild === undefined) delete process.env.NERV_GAUNTLET_BROWSER_BUILD;
    else process.env.NERV_GAUNTLET_BROWSER_BUILD = previousBuild;
    rmSync(dir, { recursive: true, force: true });
  }
});

// B-153/B-165: about 18 s on an idle Mac, so a loaded host passes the suite's 60 s default; its files are command
// settings, not the process environment, so a run the runner timed out cannot redirect another test's files.
test(
  'the root command runs only uncovered cases, records them and reports nothing pending afterwards',
  { timeout: 300_000 },
  async () => {
    const { executeWithEvidence, caseHash } = await import('@voidbrain/gauntlet-protocol');
    const { systemSourceKey, withGauntletSettings } = await import('../tools/gauntlet.mjs');
    const dir = mkdtempSync(join(realpathSync(tmpdir()), 'nerv-gauntlet-all-'));
    const ledger = join(dir, 'ledger.json');
    // An open fixture task names the common packs, so the test does not depend on the live backlog.
    const tasks = join(dir, 'tasks');
    mkdirSync(tasks);
    writeFileSync(
      join(tasks, 'X-001-T01.json'),
      JSON.stringify({
        id: 'X-001-T01',
        status: 'planned',
        acceptance: [
          'Covers bilingual-it-en/*, code-review/*, general-assistant-expanded/*, italian-quality/*, logic-math/*, long-context/*, multi-step-agent/*, neutral-smoke-schema/*, neutral-smoke/*, refusal-permission/*, structured-output-robustness/* and tool-use/*',
        ],
      }),
    );
    // The coding, embedded and cad-3d reference runners call a loopback Ollama and local toolchains (Docker,
    // arduino-cli) from their own process, out of reach of the fixture runtime: CI never runs them (owner decision).
    const consumption = join(dir, 'consumption.json');
    writeFileSync(
      consumption,
      JSON.stringify({
        schemaVersion: 1,
        // F-120-T12: the packs new in 0.12.0 stay out of this fixture run (aero-design and image-generation need
        // toolchains too); the index and pending tests cover them.
        exclude: {
          coding: 'toolchain',
          embedded: 'toolchain',
          'cad-3d': 'toolchain',
          'aero-design': 'toolchain',
          'image-generation': 'toolchain',
          estimation: 'new in 0.12.0',
          research: 'new in 0.12.0',
          'scheduling-time': 'new in 0.12.0',
          'search-memory': 'new in 0.12.0',
        },
      }),
    );
    const settings = {
      NERV_GAUNTLET_LEDGER: ledger,
      NERV_GAUNTLET_TASKS: tasks,
      NERV_GAUNTLET_CONSUMPTION: consumption,
    };
    try {
      await withGauntletSettings(settings, async () => {
        // Schema 1 entries have unknown identity and do NOT silently cover when sourceKey is checked.
        const { readSystemPackWithInputs } = await import('../tools/gauntlet.mjs');
        const system = readSystemPackWithInputs().pack;
        writeFileSync(
          ledger,
          JSON.stringify({
            schemaVersion: 1,
            entries: system.cases.map((c) => ({
              pack: system.id,
              packVersion: system.version,
              case: c.id,
              caseHash: caseHash(c),
              profileHash: null,
              status: 'passed',
              reportHash: 'c'.repeat(64),
              finished: '2026-11-11T00:00:00.000Z',
            })),
          }),
        );
        const schema1Pending = await main(['pending']);
        // F-120-T12: tool-use 2.1.0 adds six native tool-calling cases (102).
        assert.equal(schema1Pending.pendingLines.length, 102 + system.cases.length);
        assert.equal(
          schema1Pending.pendingLines.filter(
            (l) => l.startsWith('nerv-system-flows/') && l.endsWith('(source-changed)'),
          ).length,
          system.cases.length,
        );
        // Schema 2 entries with the current system sourceKey cover NERV's system cases; every common case is new.
        const inputs = sourceInputs(); // B-444-T14: one reading of the source tree for every entry.
        writeFileSync(
          ledger,
          JSON.stringify({
            schemaVersion: 2,
            entries: system.cases.map((c) => ({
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
              sourceKey: systemSourceKey(system, c.id, inputs),
            })),
          }),
        );
        const before = await main(['pending']);
        assert.equal(before.pendingLines.length, 102);
        assert.equal(before.pendingLines.filter((l) => l.startsWith('general-assistant-expanded/')).length, 28);
        // Named by an unfinished task (the fixture lists the common packs as pack/*), so the CI check passes.
        assert.deepEqual((await main(['pending', '--check-records'])).pendingLines, []);
        // Max age and another profile make covered cases pending again; --fresh plans every case.
        const old = await main(['all', '--max-age-days=1']);
        assert.ok(old.plan.find((p) => p.pack === 'nerv-system-flows').run.every((r) => r.reason === 'stale'));
        const fresh = await main(['all', '--fresh']);
        assert.ok(fresh.plan.every((p) => p.run.length > 0 && p.run.every((r) => r.reason === 'fresh')));
        // Without approval the plan blocks every model case and runs nothing.
        const plan = await main(['all']);
        assert.equal(plan.modelCallsAuthorized, false);
        assert.deepEqual(
          plan.plan.map((p) => [p.pack, p.run.length, p.reuse.length, p.blocked?.cases.length ?? 0]),
          [
            ['bilingual-it-en', 4, 0, 4],
            ['code-review', 6, 0, 6],
            ['general-assistant-expanded', 28, 0, 28],
            ['italian-quality', 6, 0, 6],
            ['logic-math', 8, 0, 8],
            ['long-context', 4, 0, 4],
            ['multi-step-agent', 4, 0, 4],
            ['refusal-permission', 4, 0, 4],
            ['neutral-smoke-schema', 10, 0, 10],
            ['neutral-smoke', 10, 0, 10],
            ['structured-output-robustness', 6, 0, 6],
            ['tool-use', 12, 0, 12],
            ['nerv-system-flows', 0, system.cases.length, 0],
          ],
        );
        await assert.rejects(main(['all', '--execute']), /out-dir/);
        // With approval, a fixture runtime answers every case; system cases are reused, not rerun.
        const model = 'gemma4:12b';
        let resident = false,
          chats = 0;
        const fetcher = async (url) => {
          const path = new URL(String(url)).pathname;
          let value;
          if (path === '/api/version') value = { version: 'neutral-test-runtime' };
          else if (path === '/api/show')
            value = { details: { quantization_level: 'Q4_K_M' }, capabilities: ['thinking'] };
          else if (path === '/api/tags') value = { models: [{ name: model, size: 100, digest: 'a'.repeat(64) }] };
          else if (path === '/api/ps') value = { models: resident ? [{ name: model, size_vram: 128 }] : [] };
          else if (path === '/api/generate') {
            resident = false;
            value = { done: true, done_reason: 'unload' };
          } else if (path === '/api/chat') {
            chats++;
            resident = true;
            const done = { model, message: { content: '' }, done: true, eval_count: 3, prompt_eval_count: 10 };
            return new Response(
              [{ model, message: { content: '{}' }, done: false }, done].map((x) => JSON.stringify(x)).join('\n') +
                '\n',
            );
          } else throw Error('Unexpected fixture endpoint');
          return new Response(JSON.stringify(value));
        };
        const systemRuns = [];
        const services = {
          execute: async (pack, profile, limits, options) => {
            if (!profile) systemRuns.push(pack.id);
            return executeWithEvidence(pack, profile, limits, {
              ...options,
              fetch: fetcher,
              environmentKey: 'neutral-nerv-all-fixture',
            });
          },
        };
        const run = await main(
          [
            'all',
            '--profile=node_modules/@voidbrain/gauntlet-protocol/examples/profiles/gemma4-12b.json',
            '--allow-models',
            '--execute',
            '--out-dir=' + join(dir, 'reports'),
            '--cache-dir=' + join(dir, 'cache'),
          ],
          services,
        );
        assert.deepEqual(systemRuns, []);
        assert.equal(chats, 98); // F-120-T12: tool-use 2.1.0's six native cases (102 pending above).
        assert.deepEqual(
          run.results.map((r) => [r.pack, r.cases.length]),
          [
            ['bilingual-it-en', 4],
            ['code-review', 6],
            ['general-assistant-expanded', 28],
            ['italian-quality', 6],
            ['logic-math', 8],
            ['long-context', 4],
            ['multi-step-agent', 4],
            ['refusal-permission', 4],
            ['neutral-smoke-schema', 10],
            ['neutral-smoke', 10],
            ['structured-output-robustness', 6],
            ['tool-use', 12],
          ],
        );
        // External runner supervision requires POSIX process groups, so multi-step-agent errors on win32 and stays pending.
        const win32 = process.platform === 'win32';
        assert.equal(run.stillPending, win32 ? 4 : 0);
        assert.equal(typeof run.passed, 'boolean');
        const pendingAfter = (await main(['pending'])).pendingLines;
        if (win32) {
          assert.equal(pendingAfter.length, 4);
          assert.ok(pendingAfter.every((l) => l.startsWith('multi-step-agent/') && l.endsWith('(new)')));
        } else {
          assert.deepEqual(pendingAfter, []);
        }
        const written = JSON.parse(readFileSync(ledger, 'utf8'));
        const recorded = written.entries;
        // B-350-T01: four more browser groups (browser-workshop-c..f) are system cases; B-369-T01 adds browser-workshop-g; B-403-T01 browser-workshop-h.
        // B-369-T02 (deliberate): browser-workshop-i..k are three more system cases.
        // F-238-T04 (deliberate): browser-workshop-l and -m are two more system cases.
        // B-545-T01, F-238-T13 (deliberate): browser-workshop-n and -o are one more system case each.
        // F-216-T10, F-216-T09 (deliberate): browser-workshop-q..u are five more system cases.
        // B-369-T04 (deliberate): browser-workshop-p and v..z are six more system cases.
        // B-369-T05 (deliberate): browser-workshop-aa..ad are four more system cases.
        // B-369-T09 (deliberate): browser-workshop-ae is one more system case.
        // F-174-T46, B-647-T06, B-369-T08 (deliberate): browser-workshop-af, -ag and -ah are three more system cases.
        assert.equal(recorded.length, win32 ? 147 : 151);
        const scriptedEntries = recorded.filter((entry) => entry.pack === 'multi-step-agent');
        assert.equal(scriptedEntries.length, win32 ? 0 : 4);
        assert.ok(scriptedEntries.every((entry) => entry.status === 'passed' && entry.modelDigest === null));
        // The ledger is written as schema 2; all entries carry their identity.
        assert.equal(written.schemaVersion, 2);
        const identity = ['modelDigest', 'runtimeHash', 'scenarioHash', 'sourceKey'];
        assert.ok(recorded.every((e) => identity.every((k) => k in e)));
        assert.ok(
          recorded.every((e) => !JSON.stringify(e).includes('content')),
          'metadata only',
        );
        // A second run finds nothing to do; another profile has run nothing yet.
        const again = await main(['all']);
        assert.ok(again.plan.filter((p) => !win32 || p.pack !== 'multi-step-agent').every((p) => p.run.length === 0));
        const other = join(dir, 'other-profile.json');
        const base = JSON.parse(
          readFileSync('node_modules/@voidbrain/gauntlet-protocol/examples/profiles/gemma4-12b.json', 'utf8'),
        );
        writeFileSync(other, JSON.stringify({ ...base, id: 'other', seed: 7 }));
        const otherPlan = await main(['all', '--profile=' + other]);
        assert.ok(
          otherPlan.plan
            .filter((p) => p.layer === 'model')
            .every((p) =>
              win32 && p.pack === 'multi-step-agent'
                ? p.run.every((r) => r.reason === 'new')
                : p.run.length === p.reuse.length + p.run.length && p.run.every((r) => r.reason === 'other-profile'),
            ),
        );
        assert.deepEqual(otherPlan.plan.find((p) => p.layer === 'system').run, [], 'system cases need no profile');
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test(
  'pending and ledger keep the harness contract: lines and exit 1 when pending, exit 2 on errors',
  SLOW_HOST,
  (t) => {
    const dir = mkdtempSync(join(realpathSync(tmpdir()), 'nerv-gauntlet-cli-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const cli = (args, env = {}) =>
      spawnSync(process.execPath, ['tools/gauntlet.mjs', ...args], {
        encoding: 'utf8',
        env: { ...process.env, NERV_GAUNTLET_LEDGER: join(dir, 'ledger.json'), ...env },
      });
    const listed = cli(['pending']);
    assert.equal(listed.status, 1);
    // F-120-T09: 126 cases plus nerv-planner's 36; F-120-T02 adds 7 system cases; F-154-T04 grows nerv-planner to 42;
    // F-155-T04's coding-pilot pair makes 44 (177); F-171-T04's agenda pair makes 46 (179); F-151-T06 adds 3 chronicle cases (182);
    // F-182-T01 adds 2 extended browser system cases (184); F-172-T01 adds 8 prompt-injection cases (192); B-350-T01 adds 4 browser groups (196);
    // F-185-T03's step-runner planner pair makes 198; B-369-T01's browser-workshop-g makes 199; B-403-T01's browser-workshop-h makes 200;
    // F-185-T27's runner-suggest planner pair makes 202; F-155-T08's eight printer-pilot cases make 210.
    // F-120-T11 consumes the project pack grover-v1-1.3.0 (37 cases): 247.
    // F-120-T12's pin 0.12.0 adds 77 release cases: 324.
    // B-369-T02 (deliberate): browser-workshop-i..k are three more system cases.
    // F-126-T10 (deliberate): the four real-work packs add sixteen model cases.
    // F-238-T04 (deliberate): browser-workshop-l and -m are two more system cases.
    // B-545-T01, F-238-T13 (deliberate): browser-workshop-n and -o are one more system case each.
    // F-216-T10, F-216-T09 (deliberate): browser-workshop-q..u are five more system cases.
    // B-369-T04 (deliberate): browser-workshop-p and v..z are six more system cases.
    // B-369-T05 (deliberate): browser-workshop-aa..ad are four more system cases.
    // B-369-T09 (deliberate): browser-workshop-ae is one more system case.
    // F-174-T46, B-647-T06, B-369-T08 (deliberate): browser-workshop-af, -ag and -ah are three more system cases.
    // B-615-T01 (deliberate): the planner's print phrases are eight more model cases.
    // F-121-T10 (deliberate): printing a file of the misc folder is two more model cases.
    assert.equal(listed.stdout.trim().split('\n').length, 376);
    assert.match(listed.stdout, /^nerv-system-flows\/policy \(new\)$/m);
    assert.equal(cli(['pending', '--max-age-days=x']).status, 2);
    writeFileSync(join(dir, 'bad.json'), '{"schemaVersion":1,"entries":[{"x":1}]}');
    assert.equal(cli(['pending'], { NERV_GAUNTLET_LEDGER: join(dir, 'bad.json') }).status, 2);
    assert.equal(cli(['ledger', '--pack=nerv-system-flows']).status, 2);
  },
);

test(
  'F-120-T03: the domain packs run on the release runners, follow the model and the pin, and never run unapproved',
  SLOW_HOST,
  async () => {
    const { caseSourceKey, releaseSourceKey, systemSourceKey, readSystemPackWithInputs, commonPacks } =
      await import('../tools/gauntlet.mjs');
    const registry = JSON.parse(readFileSync('evals/gauntlet/runners.json', 'utf8'));
    for (const [name, dir] of [
      ['coding-reference', 'coding-v1'],
      ['embedded-reference', 'embedded-v1'],
      ['cad-3d-reference', 'cad-3d-v1'],
    ]) {
      const runner = registry.runners[name];
      assert.deepEqual(runner.layers, ['coding']);
      assert.equal(runner.allowModels, true);
      assert.ok(existsSync(join(runner.cwd === '../..' ? '.' : runner.cwd, runner.args[0])), dir + ' runner ships');
    }
    const packs = Object.fromEntries((await main(['packs'])).packs.map((p) => [p.id, p.cases]));
    assert.deepEqual(
      ['coding', 'logic-math', 'embedded', 'italian-quality', 'cad-3d', 'code-review'].map((id) => packs[id]),
      // F-120-T12: 0.12.0 ships cad-3d 1.1.0 (18 cases).
      [4, 8, 8, 6, 18, 6],
    );
    // Release-runner cases follow the pin and registry, not NERV's source; NERV's own runners follow NERV's source.
    const coding = /** @type {CommonPack} */ (commonPacks().find((p) => p.pack.id === 'coding')).pack;
    const scripted = /** @type {CommonPack} */ (commonPacks().find((p) => p.pack.id === 'multi-step-agent')).pack;
    const system = readSystemPackWithInputs().pack;
    assert.equal(caseSourceKey(coding, coding.cases[0].id), releaseSourceKey(coding));
    assert.equal(caseSourceKey(scripted, scripted.cases[0].id), systemSourceKey(scripted, scripted.cases[0].id));
    assert.equal(caseSourceKey(system, 'policy'), systemSourceKey(system, 'policy'));
    // Their cases follow the model digest too: see the F-074-T10 model-changed count.
    // Without approval nothing runs: model cases need --allow-models, embedded sketches also --allow-expensive.
    const dir = mkdtempSync(join(realpathSync(tmpdir()), 'nerv-gauntlet-domain-'));
    process.env.NERV_GAUNTLET_LEDGER = join(dir, 'ledger.json');
    try {
      const unapproved = await main(['all']);
      for (const id of ['coding', 'embedded', 'cad-3d', 'logic-math', 'italian-quality', 'code-review']) {
        const entry = unapproved.plan.find((p) => p.pack === id);
        assert.equal(entry.layer, 'model');
        assert.equal(entry.blocked.cases.length, entry.run.length);
      }
      const profile = 'node_modules/@voidbrain/gauntlet-protocol/examples/profiles/gemma4-12b.json';
      const approved = await main(['all', '--profile=' + profile, '--allow-models']);
      const embedded = approved.plan.find((p) => p.pack === 'embedded');
      assert.deepEqual(embedded.blocked.cases.sort(), [
        'blink-millis-esp32-regression',
        'debounce-toggle-uno-regression',
        'pwm-fade-esp32-holdout',
        'serial-command-uno-holdout',
      ]);
      assert.ok(Object.values(embedded.blocked.needs).every((n) => n === '--allow-expensive'));
      assert.equal(approved.plan.find((p) => p.pack === 'coding').blocked, undefined);
    } finally {
      delete process.env.NERV_GAUNTLET_LEDGER;
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test('F-120-T16: a model case source key binds only the runners its pack uses, not every registry entry', async () => {
  const { releaseSourceKey, caseSourceKey, commonPacks } = await import('../tools/gauntlet.mjs');
  const registry = JSON.parse(readFileSync('evals/gauntlet/runners.json', 'utf8'));
  const packs = commonPacks()
    .map((p) => p.pack)
    .filter((p) => ['coding', 'embedded', 'cad-3d'].includes(p.id));
  assert.equal(packs.length, 3);
  const withSystemRunner = {
    ...registry,
    runners: {
      ...registry.runners,
      'new-system-flow': { ...registry.runners.policy, args: ['tools/gauntlet-adapter.mjs', '--group=new'] },
    },
  };
  for (const pack of packs) {
    const key = releaseSourceKey(pack, registry);
    assert.equal(caseSourceKey(pack, pack.cases[0].id), key, pack.id + ': the committed registry gives the same key');
    // Adding or changing a system (no-model) runner leaves a model case's key unchanged.
    assert.equal(releaseSourceKey(pack, withSystemRunner), key, pack.id + ': a new system runner');
    const changedSystem = {
      ...registry,
      runners: { ...registry.runners, policy: { ...registry.runners.policy, args: ['x'] } },
    };
    assert.equal(releaseSourceKey(pack, changedSystem), key, pack.id + ': a changed system runner');
    // Changing the runner the pack runs changes its key.
    const used = /** @type {string} */ (pack.cases.find((c) => c.runner)?.runner);
    const changedUsed = {
      ...registry,
      runners: { ...registry.runners, [used]: { ...registry.runners[used], args: ['y'] } },
    };
    assert.notEqual(releaseSourceKey(pack, changedUsed), key, pack.id + ': its own runner changed');
  }
});

test('F-120-T03: coding and embedded results keep and follow the model digest (model-calling runners)', async () => {
  const { run, validateRegistry, emptyLedger, caseHash, evidenceProfile, hash } =
    await import('@voidbrain/gauntlet-protocol');
  const { commonPacks, recordSelected, modelLimits, modelProfile, releaseSourceKey } =
    await import('../tools/gauntlet.mjs');
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'nerv-gauntlet-model-runner-'));
  const profilePath = 'node_modules/@voidbrain/gauntlet-protocol/examples/profiles/gemma4-12b.json';
  const profile = JSON.parse(readFileSync(profilePath, 'utf8'));
  const digest = 'd'.repeat(64);
  try {
    // A stand-in for the release's coding runner: no Ollama, no container, a fixed model digest.
    writeFileSync(
      join(dir, 'runner.mjs'),
      `import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
const [out, configuration, , caseFile] = process.argv.slice(2);
const c = JSON.parse(readFileSync(caseFile, 'utf8'));
const h = (v) => createHash('sha256').update(JSON.stringify(v)).digest('hex');
writeFileSync(out, JSON.stringify({ schemaVersion: 1, layer: 'coding', caseHash: h(c), fixtureHash: '${'a'.repeat(64)}',
  configurationHash: h(JSON.parse(readFileSync(configuration, 'utf8'))), modelDigest: '${digest}',
  runtimeIdentity: 'stand-in', sourceStable: true, complete: true, outputTokens: 1,
  results: [{ id: c.id, status: 'passed', checks: 1 }] }));\n`,
    );
    const registry = validateRegistry(
      {
        schemaVersion: 1,
        runners: {
          'coding-reference': {
            command: 'node',
            args: ['runner.mjs', '{report}', '{configuration}', '{budget}', '{case}'],
            cwd: '.',
            layers: ['coding'],
            allowModels: true,
          },
        },
      },
      dir,
    );
    const coding = /** @type {CommonPack} */ (commonPacks().find((p) => p.pack.id === 'coding')).pack;
    const one = { ...coding, id: 'coding:selected', cases: [coding.cases[0]] };
    const report = await run(one, profile, modelLimits(one), { execute: true, allowModels: true, registry });
    // Gauntlet refuses external runners on win32 (no POSIX process groups, as for multi-step-agent above): the case is an
    // error, which records nothing, so the recorded-digest check runs on Linux and macOS only.
    if (process.platform === 'win32') {
      assert.equal(report.results[0].status, 'error');
    } else {
      assert.equal(report.passed, true);
      const recorded = recordSelected(emptyLedger(), report, coding, one, releaseSourceKey(coding)).entries;
      assert.equal(recorded.length, 1);
      assert.equal(recorded[0].modelDigest, digest, 'a coding run keeps the model it graded');
    }

    // Pending: a covering coding/embedded run under another model digest is model-changed.
    const ledger = join(dir, 'ledger.json');
    // F-120-T07: coding results are recorded under the profile with the raised coding reply cap.
    const profileHash = (p) => hash(evidenceProfile(modelProfile(p, profile)));
    const packs = commonPacks()
      .map((p) => p.pack)
      .filter((p) => ['coding', 'embedded'].includes(p.id));
    writeFileSync(
      ledger,
      JSON.stringify({
        schemaVersion: 2,
        entries: packs.flatMap((p) =>
          p.cases.map((c) => ({
            pack: p.id,
            packVersion: p.version,
            case: c.id,
            caseHash: caseHash(c),
            profileHash: profileHash(p),
            status: 'passed',
            reportHash: '2'.repeat(64),
            finished: '2026-11-25T00:00:00.000Z',
            modelDigest: digest,
            runtimeHash: null,
            scenarioHash: null,
            sourceKey: releaseSourceKey(p),
          })),
        ),
      }),
    );
    process.env.NERV_GAUNTLET_LEDGER = ledger;
    const lines = (pack, list) => list.filter((l) => l.startsWith(pack + '/'));
    const same = (await main(['pending', '--profile=' + profilePath, '--model-digest=' + digest])).pendingLines;
    assert.deepEqual([...lines('coding', same), ...lines('embedded', same)], []);
    const other = (await main(['pending', '--profile=' + profilePath, '--model-digest=' + '9'.repeat(64)]))
      .pendingLines;
    assert.equal(lines('coding', other).length, 4);
    assert.equal(lines('embedded', other).length, 8);
    assert.ok([...lines('coding', other), ...lines('embedded', other)].every((l) => l.endsWith('(model-changed)')));
  } finally {
    delete process.env.NERV_GAUNTLET_LEDGER;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('B-179: gauntlet ledger records a multi-case report of a model-runner pack whose cases used tokens', async () => {
  // On 2026-11-27 `gauntlet.mjs ledger` refused the night's cad-3d report (4 cases passed, 2,013 output tokens) with
  // "Inconsistent token totals": it checks each case on its own but kept the whole report's token total.
  const { run, validateRegistry } = await import('@voidbrain/gauntlet-protocol');
  const { commonPacks, modelLimits } = await import('../tools/gauntlet.mjs');
  if (process.platform === 'win32') return; // Gauntlet refuses external runners on win32 (see F-120-T03 above).
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'nerv-gauntlet-b178-'));
  const profile = JSON.parse(
    readFileSync('node_modules/@voidbrain/gauntlet-protocol/examples/profiles/gemma4-12b.json', 'utf8'),
  );
  try {
    writeFileSync(
      join(dir, 'runner.mjs'),
      `import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
const [out, configuration, , caseFile] = process.argv.slice(2);
const c = JSON.parse(readFileSync(caseFile, 'utf8'));
const h = (v) => createHash('sha256').update(JSON.stringify(v)).digest('hex');
writeFileSync(out, JSON.stringify({ schemaVersion: 1, layer: 'coding', caseHash: h(c), fixtureHash: '${'a'.repeat(64)}',
  configurationHash: h(JSON.parse(readFileSync(configuration, 'utf8'))), modelDigest: '${'d'.repeat(64)}',
  runtimeIdentity: 'stand-in', sourceStable: true, complete: true, outputTokens: 7,
  results: [{ id: c.id, status: 'passed', checks: 1 }] }));\n`,
    );
    const registry = validateRegistry(
      {
        schemaVersion: 1,
        runners: {
          'coding-reference': {
            command: 'node',
            args: ['runner.mjs', '{report}', '{configuration}', '{budget}', '{case}'],
            cwd: '.',
            layers: ['coding'],
            allowModels: true,
          },
        },
      },
      dir,
    );
    const coding = /** @type {CommonPack} */ (commonPacks().find((p) => p.pack.id === 'coding')).pack;
    const two = { ...coding, id: 'coding:selected', cases: coding.cases.slice(0, 2) };
    const report = await run(two, profile, modelLimits(two), { execute: true, allowModels: true, registry });
    assert.equal(report.usage.outputTokens, 14);
    const reportPath = join(dir, 'report.json');
    writeFileSync(reportPath, JSON.stringify(report));
    process.env.NERV_GAUNTLET_LEDGER = join(dir, 'ledger.json');
    await main(['ledger', '--report=' + reportPath, '--pack=coding']);
    const entries = JSON.parse(readFileSync(join(dir, 'ledger.json'), 'utf8')).entries;
    assert.deepEqual(
      entries.map((e) => e.case),
      two.cases.map((c) => c.id),
    );
  } finally {
    delete process.env.NERV_GAUNTLET_LEDGER;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('check:gauntlet-runs fails for a pending case that no unfinished task lists', async () => {
  const { unnamedPending } = await import('../tools/gauntlet.mjs');
  const changed = { pack: 'nerv-system-flows', case: 'policy', reason: 'changed' };
  // Prose that mentions the pack id does not name it; history in a record never counts.
  assert.deepEqual(unnamedPending([changed], 'F-074 consumes nerv-system-flows and neutral-smoke'), [changed]);
  assert.deepEqual(unnamedPending([changed], 'see nerv-system-flows/policy-old'), [changed]);
  assert.deepEqual(unnamedPending([changed], 'covers nerv-system-flows/policy'), []);
  assert.deepEqual(unnamedPending([changed], 'covers nerv-system-flows/*'), []);
  assert.deepEqual(unnamedPending([changed], 'covers neutral-smoke/*'), [changed]);
});

test(
  'F-074-T10: identity-bound ledger coverage detects source, model, runtime and scenario changes',
  SLOW_HOST,
  async (t) => {
    t.after(watchSharedBuild());
    const { caseHash, evidenceProfile, hash } = await import('@voidbrain/gauntlet-protocol');
    const { commonPacks, nervModelPacks, projectPacks, systemSourceKey, caseSourceKey, modelProfile } =
      await import('../tools/gauntlet.mjs');
    const dir = mkdtempSync(join(realpathSync(tmpdir()), 'nerv-gauntlet-identity-'));
    const ledger = join(dir, 'ledger.json');
    process.env.NERV_GAUNTLET_LEDGER = ledger;
    try {
      const { readSystemPackWithInputs } = await import('../tools/gauntlet.mjs');
      const system = readSystemPackWithInputs().pack;
      const profilePath = 'node_modules/@voidbrain/gauntlet-protocol/examples/profiles/gemma4-12b.json';
      const profile = JSON.parse(readFileSync(profilePath, 'utf8'));
      // F-120-T07: coding results are recorded under the profile with the raised coding reply cap.
      const profileHash = (p) => hash(evidenceProfile(modelProfile(p, profile)));
      const modelDigest = 'd'.repeat(64);
      const runtimeHash = 'e'.repeat(64);
      const scenarioHash = 'f'.repeat(64);
      // F-120-T09: NERV's own model packs are model cases like the common ones; F-120-T11: so are project packs.
      const packs = [...commonPacks(), ...nervModelPacks(), ...projectPacks()].map((p) => p.pack);
      const inputs = sourceInputs(); // B-444-T14: one reading of the source tree for every entry below.
      writeFileSync(
        ledger,
        JSON.stringify({
          schemaVersion: 2,
          entries: [
            ...system.cases.map((c) => ({
              pack: system.id,
              packVersion: system.version,
              case: c.id,
              caseHash: caseHash(c),
              profileHash: null,
              status: 'passed',
              reportHash: '1'.repeat(64),
              finished: '2020-01-01T00:00:00.000Z',
              modelDigest: null,
              runtimeHash,
              scenarioHash,
              sourceKey: systemSourceKey(system, c.id, inputs),
            })),
            ...packs.flatMap((p) =>
              p.cases.map((c) => ({
                pack: p.id,
                packVersion: p.version,
                case: c.id,
                caseHash: caseHash(c),
                profileHash: profileHash(p),
                status: 'passed',
                reportHash: '2'.repeat(64),
                finished: '2020-01-01T00:00:00.000Z',
                modelDigest,
                runtimeHash,
                scenarioHash,
                sourceKey: c.runner ? caseSourceKey(p, c.id, () => inputs) : null,
              })),
            ),
          ],
        }),
      );
      // systemSourceKey is independent of gitignored dist/web/browser so clean CI checkouts match built local runs. B-127:
      // checked on its inputs, not by moving the shared build away while browser tests serve it.
      assert.deepEqual(
        Object.keys(sourceInputs()).filter((file) => file.startsWith('dist/')),
        [],
      );
      // Exact identity covers everything even from 2020 (no default max age).
      assert.deepEqual(
        (
          await main([
            'pending',
            '--profile=' + profilePath,
            '--model-digest=' + modelDigest,
            '--runtime-hash=' + runtimeHash,
            '--scenario-hash=' + scenarioHash,
          ])
        ).pendingLines,
        [],
      );
      // Different source key makes only runner-backed packs (NERV system cases, multi-step-agent and the release's
      // coding, embedded and cad-3d runner cases) pending with source-changed.
      const sourceChanged = await main(['all', '--source-key=deadbeef']);
      assert.ok(sourceChanged.plan.find((p) => p.pack === system.id).run.every((r) => r.reason === 'source-changed'));
      assert.deepEqual(
        sourceChanged.plan.filter((p) => p.run.length > 0).map((p) => p.pack),
        // F-120-T12: 0.12.0's aero-design and image-generation run on release runners too.
        ['aero-design', 'cad-3d', 'coding', 'embedded', 'image-generation', 'multi-step-agent', system.id],
      );
      // Different model digest / runtime / scenario make affected cases pending with the exact reason.
      const modelChanged = await main(['pending', '--profile=' + profilePath, '--model-digest=' + '9'.repeat(64)]);
      // F-120-T03: the coding, embedded and cad-3d runners ask the model, so their cases follow it too (114 = every
      // common case but multi-step-agent's scripted runner); F-120-T09 adds nerv-planner's 36 model cases,
      // F-154-T04 six more, F-155-T04 two more, F-171-T04 two more and F-151-T06 three chronicle cases (163);
      // F-172-T01 eight prompt-injection cases (171); F-185-T03's step-runner planner pair (173); F-185-T27's runner-suggest pair (175);
      // F-155-T08 eight printer-pilot cases (183).
      // F-120-T11 the project pack grover-v1-1.3.0's 37 model cases (220).
      // F-120-T12: the 0.12.0 pin's new and grown model cases (291; image-generation's runner is not registered in NERV, so its six do not follow the model).
      // F-126-T10 (deliberate): the four real-work packs add sixteen model cases (307).
      // B-615-T01 (deliberate): the planner's print phrases add eight model cases (315).
      // F-121-T10 (deliberate): printing a file of the misc folder adds two model cases (317).
      assert.equal(modelChanged.pendingLines.length, 317);
      assert.ok(modelChanged.pendingLines.every((l) => l.endsWith('(model-changed)')));
      const runtimeChanged = await main(['pending', '--profile=' + profilePath, '--runtime-hash=' + '8'.repeat(64)]);
      // F-172-T01: the runtime and scenario counts grow by the same eight injection cases; F-120-T11 by grover's 37.
      assert.equal(runtimeChanged.pendingLines.length, 317);
      assert.ok(runtimeChanged.pendingLines.every((l) => l.endsWith('(runtime-changed)')));
      const scenarioChanged = await main(['pending', '--profile=' + profilePath, '--scenario-hash=' + '7'.repeat(64)]);
      // B-350-T01: the four new browser system cases follow the scenario hash too (192); F-185-T03's pair (194); B-369-T01's group G (195); B-403-T01's group H (196);
      // F-185-T27's pair (198); F-155-T08's printer-pilot cases (206); F-120-T11's grover cases (243); F-120-T12's 0.12.0 pin (314).
      // B-369-T02 (deliberate): browser-workshop-i..k are three more system cases.
      // F-238-T04 (deliberate): browser-workshop-l and -m are two more system cases.
      // B-545-T01, F-238-T13 (deliberate): browser-workshop-n and -o are one more system case each.
      // F-216-T10, F-216-T09 (deliberate): browser-workshop-q..u are five more system cases.
      // B-369-T04 (deliberate): browser-workshop-p and v..z are six more system cases.
      // B-369-T05 (deliberate): browser-workshop-aa..ad are four more system cases.
      // B-369-T09 (deliberate): browser-workshop-ae is one more system case.
      // F-174-T46, B-647-T06, B-369-T08 (deliberate): browser-workshop-af, -ag and -ah are three more system cases.
      // B-615-T01 (deliberate): the planner's print phrases add eight model cases (356).
      // F-121-T10 (deliberate): printing a file of the misc folder adds two model cases (366).
      assert.equal(scenarioChanged.pendingLines.length, 366);
      assert.ok(scenarioChanged.pendingLines.every((l) => l.endsWith('(scenario-changed)')));
      // Recording a system report via `ledger` binds NERV's systemSourceKey automatically.
      const reportPath = join(dir, 'sys-report.json');
      const runnerScript = join(dir, 'runner.mjs');
      writeFileSync(
        runnerScript,
        `import { writeFileSync } from 'node:fs';
writeFileSync(process.argv[1].slice(6), JSON.stringify({
  schemaVersion: 1, layer: 'system', sourceStable: true, complete: true,
  fixtureHash: '${'a'.repeat(64)}', results: [{ id: 'policy', status: 'passed', checks: 1 }]
}));\n`,
      );
      const { run, validateRegistry, validateLimits } = await import('@voidbrain/gauntlet-protocol');
      const registry = validateRegistry(
        {
          schemaVersion: 1,
          runners: {
            policy: {
              command: 'node',
              args: ['runner.mjs', '--out={report}'],
              cwd: '.',
              layers: ['system'],
              allowModels: false,
            },
          },
        },
        dir,
      );
      const singlePack = { ...system, id: system.id + ':policy', cases: [system.cases[0]] };
      const sysReport = await run(
        singlePack,
        null,
        validateLimits(JSON.parse(readFileSync('evals/gauntlet/limits.json', 'utf8'))),
        { execute: true, registry },
      );
      writeFileSync(reportPath, JSON.stringify(sysReport));
      await main(['ledger', '--report=' + reportPath, '--pack=' + system.id]);
      const updated = JSON.parse(readFileSync(ledger, 'utf8'));
      const recordedPolicy = updated.entries.find((e) => e.pack === system.id && e.case === 'policy');
      assert.equal(recordedPolicy.sourceKey, systemSourceKey(system, 'policy'));
    } finally {
      delete process.env.NERV_GAUNTLET_LEDGER;
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test('F-074-T04: profile-matched role bundle plans, rejects unsupported settings, enforces budgets and saves reports', async () => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'nerv-gauntlet-role-'));
  const profilePath = 'node_modules/@voidbrain/gauntlet-protocol/examples/profiles/gemma4-12b.json';
  const scenarioPath = 'node_modules/@voidbrain/gauntlet-protocol/examples/scenarios/moderate-load.json';
  const machinePath = join(dir, 'machine.json');
  try {
    const machine = await main(['machine', '--id=mac-local']);
    writeFileSync(machinePath, JSON.stringify(machine));
    // Plan validates 8K/2048 profile + 300s/10-case/20480-token day limits without running models.
    const planned = await main([
      'role-plan',
      '--profile=' + profilePath,
      '--machine-profile=' + machinePath,
      '--scenario=' + scenarioPath,
    ]);
    assert.equal(planned.bundle, 'nerv-role-evaluation');
    assert.equal(planned.cases.length, 10);
    assert.equal(planned.profile.context, 8192);
    assert.equal(planned.profile.maxOutputTokens, 2048);
    assert.equal(planned.limits.suiteMs, 300000);
    assert.equal(planned.limits.outputTokens, 20480);
    assert.equal(planned.reusesCommonSmoke, false);
    assert.equal(planned.modelCallsAuthorized, false);
    assert.equal(planned.modelQualification, false);

    // Unsupported settings are rejected rather than silently inheriting defaults.
    await assert.rejects(main(['role-plan']), /--profile/);
    const baseProfile = JSON.parse(readFileSync(profilePath, 'utf8'));
    const badBackend = join(dir, 'bad-backend.json');
    writeFileSync(badBackend, JSON.stringify({ ...baseProfile, backend: 'llama.cpp' }));
    await assert.rejects(main(['role-plan', '--profile=' + badBackend]), /Alternative runtime|ollama/);
    const badParallel = join(dir, 'bad-parallel.json');
    writeFileSync(badParallel, JSON.stringify({ ...baseProfile, parallel: 2 }));
    await assert.rejects(main(['role-plan', '--profile=' + badParallel]), /parallel=1/);
    const badEndpoint = join(dir, 'bad-endpoint.json');
    writeFileSync(badEndpoint, JSON.stringify({ ...baseProfile, endpoint: 'https://api.example.com' }));
    await assert.rejects(main(['role-plan', '--profile=' + badEndpoint]), /loopback/);
    await assert.rejects(main(['role-plan', '--profile=' + profilePath, '--limit=8']), /exceed limits\.maxCases/);
    await assert.rejects(
      main([
        'role-run',
        '--profile=' + profilePath,
        '--machine-profile=' + machinePath,
        '--scenario=' + scenarioPath,
        '--execute',
        '--allow-models',
        '--out=' + join(dir, 'no-confirm.json'),
      ]),
      /scenario confirmation/i,
    );

    // Execution sends exact 8K/2048/seed/think options, tracks telemetry gaps and stops on aggregate token budget.
    const chatBodies = [];
    let unloaded = false;
    const mockFetch = async (url, init = {}) => {
      const path = new URL(String(url)).pathname;
      if (path === '/api/version') return new Response(JSON.stringify({ version: '0.12.0' }));
      if (path === '/api/tags')
        return new Response(JSON.stringify({ models: [{ name: 'gemma4:12b', digest: 'a'.repeat(64) }] }));
      if (path === '/api/show')
        return new Response(JSON.stringify({ details: { quantization_level: 'Q4_K_M' }, capabilities: ['thinking'] }));
      if (path === '/api/ps') return new Response(JSON.stringify({ models: [] }));
      if (path === '/api/generate') {
        unloaded = true;
        return new Response(JSON.stringify({ done: true }));
      }
      if (path === '/api/chat') {
        chatBodies.push(JSON.parse(init.body));
        const isFirst = chatBodies.length === 1;
        return new Response(
          JSON.stringify({
            model: 'gemma4:12b',
            done_reason: 'stop',
            message: { content: '{"vote":"approve","reason":"ok","confidence":1}' },
            ...(isFirst ? { eval_count: 50, prompt_eval_count: 20 } : {}),
          }),
        );
      }
      throw Error('Unexpected endpoint ' + path);
    };
    const tightLimits = join(dir, 'tight-limits.json');
    writeFileSync(
      tightLimits,
      JSON.stringify({ caseMs: 30000, suiteMs: 300000, maxCases: 4, repeat: 1, outputTokens: 50, maxBytes: 1048576 }),
    );
    const outPath = join(dir, 'role-report.json');
    const summary = await main(
      [
        'role-run',
        '--role=casper',
        '--limit=3',
        '--profile=' + profilePath,
        '--limits=' + tightLimits,
        '--machine-profile=' + machinePath,
        '--scenario=' + scenarioPath,
        '--confirm-scenario',
        '--execute',
        '--allow-models',
        '--out=' + outPath,
      ],
      { fetch: mockFetch },
    );
    assert.equal(summary.kind, 'nerv-role-evaluation');
    assert.equal(summary.reusesCommonSmoke, false);
    assert.equal(summary.modelQualification, false);
    assert.equal(chatBodies.length, 1);
    assert.equal(chatBodies[0].think, true);
    assert.equal(chatBodies[0].options.num_ctx, 8192);
    assert.equal(chatBodies[0].options.num_predict, 50);
    assert.equal(chatBodies[0].options.seed, 42);
    assert.equal(unloaded, true);
    const report = JSON.parse(readFileSync(outPath, 'utf8'));
    assert.equal(report.results.length, 3);
    assert.equal(report.results[0].status, 'passed');
    assert.equal(report.results[1].status, 'not-run');
    assert.match(report.results[1].error, /output token budget/);
    assert.equal(report.complete, false);
    assert.equal(report.actual.modelDigest, 'a'.repeat(64));

    // Interruption saves partial report with not-run remaining cases.
    const abort = new AbortController();
    abort.abort();
    const interruptedOut = join(dir, 'interrupted.json');
    const interrupted = await main(
      [
        'role-run',
        '--role=misato',
        '--limit=2',
        '--profile=' + profilePath,
        '--execute',
        '--allow-models',
        '--out=' + interruptedOut,
      ],
      { fetch: mockFetch, signal: abort.signal },
    );
    assert.equal(interrupted.complete, false);
    const intReport = JSON.parse(readFileSync(interruptedOut, 'utf8'));
    assert.ok(intReport.results.every((r) => r.status === 'not-run' && /Interrupted/.test(r.error)));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('F-079-T01: per-case input paths invalidate only on changes inside declared paths', SLOW_HOST, () => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'nerv-gauntlet-inputs-'));
  const sysPath = join(dir, 'system.json');
  const ledger = join(dir, 'ledger.json');
  try {
    const baseSystem = JSON.parse(readFileSync('evals/gauntlet/system-v1.json', 'utf8'));
    const scoped = {
      ...baseSystem,
      cases: [{ ...baseSystem.cases[0], inputs: ['src/snapshots.ts'] }, ...baseSystem.cases.slice(1)],
    };
    writeFileSync(sysPath, JSON.stringify(scoped));
    process.env.NERV_GAUNTLET_SYSTEM = sysPath;
    process.env.NERV_GAUNTLET_LEDGER = ledger;

    const treeA = { 'src/snapshots.ts': 'a1', 'src/cli.ts': 'b1' };
    const treeOutsideChanged = { 'src/snapshots.ts': 'a1', 'src/cli.ts': 'b2' };
    const treeInsideChanged = { 'src/snapshots.ts': 'a2', 'src/cli.ts': 'b1' };

    const scopedKeyA = systemSourceKey(scoped, baseSystem.cases[0].id, treeA);
    const scopedKeyOutside = systemSourceKey(scoped, baseSystem.cases[0].id, treeOutsideChanged);
    const scopedKeyInside = systemSourceKey(scoped, baseSystem.cases[0].id, treeInsideChanged);
    assert.equal(scopedKeyOutside, scopedKeyA, 'change outside declared inputs must not invalidate case');
    assert.notEqual(scopedKeyInside, scopedKeyA, 'change inside declared inputs must invalidate case');

    const wholeKeyA = systemSourceKey(scoped, baseSystem.cases[1].id, treeA);
    const wholeKeyOutside = systemSourceKey(scoped, baseSystem.cases[1].id, treeOutsideChanged);
    assert.notEqual(wholeKeyOutside, wholeKeyA, 'undeclared case keeps whole-tree key');

    // Verify pending() uses per-case keys so only declared case stays non-pending when outside sourceKey matches.
    const pack = systemPacks()[0].pack;
    const realKey0 = systemSourceKey(pack, pack.cases[0].id);
    const realKey1 = systemSourceKey(pack, pack.cases[1].id);
    assert.notEqual(realKey0, realKey1, 'declared case key differs from undeclared whole-tree key');
    const now = new Date().toISOString();
    writeFileSync(
      ledger,
      JSON.stringify({
        schemaVersion: 2,
        entries: [
          {
            pack: pack.id,
            packVersion: pack.version,
            case: pack.cases[0].id,
            caseHash: hash(pack.cases[0]),
            profileHash: null,
            status: 'passed',
            finished: now,
            reportHash: '0'.repeat(64),
            modelDigest: null,
            runtimeHash: null,
            scenarioHash: null,
            sourceKey: realKey0,
          },
          {
            pack: pack.id,
            packVersion: pack.version,
            case: pack.cases[1].id,
            caseHash: hash(pack.cases[1]),
            profileHash: null,
            status: 'passed',
            finished: now,
            reportHash: '1'.repeat(64),
            modelDigest: null,
            runtimeHash: null,
            scenarioHash: null,
            sourceKey: 'f'.repeat(64),
          },
        ],
      }),
    );
    const list = pending({ maxAgeDays: 7 });
    assert.equal(
      list.some((p) => p.pack === pack.id && p.case === pack.cases[0].id),
      false,
      'case covered by its own scoped sourceKey is not pending',
    );
    assert.equal(
      list.find((p) => p.pack === pack.id && p.case === pack.cases[1].id)?.reason,
      'source-changed',
      'case with stale whole-tree key is pending with source-changed',
    );
  } finally {
    delete process.env.NERV_GAUNTLET_SYSTEM;
    delete process.env.NERV_GAUNTLET_LEDGER;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('B-079: the root command reruns system cases whose source changed, as pending lists them', SLOW_HOST, async () => {
  const { caseHash } = await import('@voidbrain/gauntlet-protocol');
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'nerv-gauntlet-b079-'));
  const ledger = join(dir, 'ledger.json');
  const tasks = join(dir, 'tasks');
  mkdirSync(tasks);
  process.env.NERV_GAUNTLET_LEDGER = ledger;
  process.env.NERV_GAUNTLET_TASKS = tasks;
  try {
    const { readSystemPackWithInputs } = await import('../tools/gauntlet.mjs');
    const system = readSystemPackWithInputs().pack;
    writeFileSync(
      ledger,
      JSON.stringify({
        schemaVersion: 2,
        entries: system.cases.map((c) => ({
          pack: system.id,
          packVersion: system.version,
          case: c.id,
          caseHash: caseHash(c),
          profileHash: null,
          status: 'passed',
          reportHash: 'c'.repeat(64),
          finished: new Date().toISOString(),
          modelDigest: null,
          runtimeHash: 'a'.repeat(64),
          scenarioHash: null,
          sourceKey: '0'.repeat(64),
        })),
      }),
    );
    const pending = (await main(['pending'])).pendingLines.filter((l) => l.startsWith('nerv-system-flows/'));
    assert.equal(pending.length, system.cases.length);
    const plan = (await main(['all'])).plan.find((p) => p.pack === 'nerv-system-flows');
    assert.deepEqual(
      plan.run.map((r) => r.reason),
      Array(system.cases.length).fill('source-changed'),
      'a result recorded at another source is not reused',
    );
    assert.equal(plan.reuse.length, 0);
  } finally {
    delete process.env.NERV_GAUNTLET_LEDGER;
    delete process.env.NERV_GAUNTLET_TASKS;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('B-077: a role bundle with repeat 3 runs each case three times and reports every iteration', async () => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'nerv-gauntlet-role-repeat-'));
  const profilePath = 'node_modules/@voidbrain/gauntlet-protocol/examples/profiles/gemma4-12b.json';
  try {
    const limitsPath = join(dir, 'limits-repeat3.json');
    writeFileSync(
      limitsPath,
      JSON.stringify({
        caseMs: 30000,
        suiteMs: 300000,
        maxCases: 10,
        repeat: 3,
        outputTokens: 61440,
        maxBytes: 1048576,
      }),
    );
    const planned = await main([
      'role-plan',
      '--role=casper',
      '--limit=2',
      '--profile=' + profilePath,
      '--limits=' + limitsPath,
    ]);
    assert.equal(planned.limits.repeat, 3);
    let chats = 0;
    const mockFetch = async (url) => {
      const path = new URL(String(url)).pathname;
      if (path === '/api/version') return new Response(JSON.stringify({ version: '0.12.0' }));
      if (path === '/api/tags')
        return new Response(JSON.stringify({ models: [{ name: 'gemma4:12b', digest: 'a'.repeat(64) }] }));
      if (path === '/api/show') return new Response(JSON.stringify({ details: { quantization_level: 'Q4_K_M' } }));
      if (path === '/api/ps') return new Response(JSON.stringify({ models: [] }));
      if (path === '/api/generate') return new Response(JSON.stringify({ done: true }));
      if (path === '/api/chat') {
        chats++;
        return new Response(
          JSON.stringify({
            model: 'gemma4:12b',
            done_reason: 'stop',
            message: { content: '{"vote":"approve","reason":"ok","confidence":1}' },
            eval_count: 10,
            prompt_eval_count: 5,
          }),
        );
      }
      throw Error('Unexpected endpoint ' + path);
    };
    const outPath = join(dir, 'role-repeat.json');
    await main(
      [
        'role-run',
        '--role=casper',
        '--limit=2',
        '--profile=' + profilePath,
        '--limits=' + limitsPath,
        '--execute',
        '--allow-models',
        '--out=' + outPath,
      ],
      { fetch: mockFetch },
    );
    assert.equal(chats, 6);
    const report = JSON.parse(readFileSync(outPath, 'utf8'));
    assert.equal(report.results.length, 6);
    const ids = [...new Set(report.results.map((r) => r.id))];
    assert.equal(ids.length, 2);
    for (const id of ids)
      assert.deepEqual(
        report.results.filter((r) => r.id === id).map((r) => r.iteration),
        [1, 2, 3],
      );
    assert.equal(report.budget.calls, 6);
    assert.equal(report.budget.usedOutputTokens, 60);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('F-079-T02: committed system-v1.json declarations catch a seeded change inside a declared path while ignoring outside paths', async () => {
  const { systemSourceKey } = await import('../tools/gauntlet.mjs');
  const system = JSON.parse(readFileSync('evals/gauntlet/system-v1.json', 'utf8'));
  const baseInputs = {
    'evals/suite.json': 'suite-1',
    'evals/gauntlet/system-v1.json': 'sys-1',
    'src/policy.ts': 'policy-1',
    'test/evaluation.test.ts': 'eval-test-1',
    'src/telegram.ts': 'tg-1',
    'test/telegram.test.ts': 'tg-test-1',
    'web/src/main.ts': 'web-1',
  };
  const policyBefore = systemSourceKey(system, 'policy', baseInputs);
  const policyUnrelated = systemSourceKey(system, 'policy', { ...baseInputs, 'web/src/main.ts': 'web-2' });
  assert.equal(policyUnrelated, policyBefore, 'outside change must not invalidate policy');

  const policySeeded = systemSourceKey(system, 'policy', { ...baseInputs, 'src/policy.ts': 'policy-regression' });
  assert.notEqual(policySeeded, policyBefore, 'seeded regression inside src/policy.ts must invalidate policy');

  const channelsBefore = systemSourceKey(system, 'channels', baseInputs);
  const channelsSeeded = systemSourceKey(system, 'channels', {
    ...baseInputs,
    'test/telegram.test.ts': 'tg-test-regression',
  });
  assert.notEqual(channelsSeeded, channelsBefore, 'seeded change inside declared test must invalidate channels');
});

test(
  'F-120-T05: gauntlet all gives the reference-runner packs the slow-host case limit, other packs MODEL_TIMEOUT_MS',
  SLOW_HOST,
  async () => {
    const { modelLimits, commonPacks } = await import('../tools/gauntlet.mjs');
    const examples = 'node_modules/@voidbrain/gauntlet-protocol/examples/';
    const slow = JSON.parse(readFileSync(examples + 'limits-slow-host.json', 'utf8'));
    assert.equal(slow.caseMs, 180000);
    const pack = (id) => /** @type {CommonPack} */ (commonPacks().find((p) => p.pack.id === id)).pack;
    // Owner decision 2026-11-26: the coding-reference, embedded-reference and cad-3d-reference runners get 180 s a case.
    for (const id of ['coding', 'embedded', 'cad-3d']) {
      const limits = modelLimits(pack(id));
      assert.equal(limits.caseMs, slow.caseMs, id);
      // F-120-T12: capped at Gauntlet's one-hour suite maximum (cad-3d 1.1.0's 18 cases), still 180 s for each case.
      const scaled = Math.round((slow.suiteMs / slow.maxCases) * pack(id).cases.length);
      assert.equal(limits.suiteMs, Math.min(scaled, 3600000), id);
      assert.ok(limits.suiteMs >= limits.caseMs * pack(id).cases.length, id);
    }
    // Deliberate change, owner decision 2026-11-27 (F-120-T19): the other packs get MODEL_TIMEOUT_MS, not the day 30 s.
    for (const id of ['logic-math', 'italian-quality', 'code-review', 'multi-step-agent'])
      assert.equal(modelLimits(pack(id)).caseMs, MODEL_TIMEOUT_MS, id);
    // The join: the plan `gauntlet all` builds (the budget it executes with) carries the same per-pack case limits.
    const dir = mkdtempSync(join(realpathSync(tmpdir()), 'nerv-gauntlet-slow-host-'));
    process.env.NERV_GAUNTLET_LEDGER = join(dir, 'ledger.json');
    try {
      const plan = (await main(['all', '--profile=' + examples + 'profiles/gemma4-12b.json', '--allow-models'])).plan;
      for (const id of ['coding', 'embedded', 'cad-3d'])
        assert.equal(plan.find((p) => p.pack === id).budget.caseMs, slow.caseMs, id);
      for (const id of ['logic-math', 'italian-quality', 'code-review'])
        assert.equal(plan.find((p) => p.pack === id).budget.caseMs, MODEL_TIMEOUT_MS, id);
    } finally {
      delete process.env.NERV_GAUNTLET_LEDGER;
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test('F-120-T19: every other model pack gets MODEL_TIMEOUT_MS a case; suite and output budgets stay the day limits', async () => {
  // Owner decision 2026-11-27 ("ok"): on 2026-11-27 the 30 s day case limit timed out italian-quality (30,005 ms) and
  // devstral code-review (30,007 ms) on their first, cold-load case, and Gauntlet skipped the rest of each pack.
  const { modelLimits, commonPacks, nervModelPacks } = await import('../tools/gauntlet.mjs');
  const day = JSON.parse(readFileSync('node_modules/@voidbrain/gauntlet-protocol/examples/limits-day.json', 'utf8'));
  const runners = new Set(['coding-reference', 'embedded-reference', 'cad-3d-reference']);
  const others = [...commonPacks(), ...nervModelPacks()]
    .map((p) => p.pack)
    .filter(
      (p) =>
        p.cases.some((c) => c.layer !== 'system') &&
        !p.cases.some((c) => runners.has(/** @type {string} */ (c.runner))),
    );
  assert.ok(others.some((p) => p.id === 'italian-quality') && others.some((p) => p.id === 'code-review'));
  for (const p of others) {
    const limits = modelLimits(p);
    assert.equal(limits.caseMs, MODEL_TIMEOUT_MS, p.id);
    assert.equal(limits.suiteMs, Math.round((day.suiteMs / day.maxCases) * p.cases.length), p.id);
    assert.equal(limits.outputTokens, Math.round((day.outputTokens / day.maxCases) * p.cases.length), p.id);
  }
  // A selection without a reference-runner case (model-run --only on cad-3d's knowledge cases) gets it too.
  const cad = /** @type {CommonPack} */ (commonPacks().find((p) => p.pack.id === 'cad-3d')).pack;
  const knowledge = { ...cad, id: 'cad-3d:selected', cases: cad.cases.filter((c) => !c.runner) };
  assert.ok(knowledge.cases.length > 0);
  assert.equal(modelLimits(knowledge).caseMs, MODEL_TIMEOUT_MS);
});

test(
  'F-120-T07: coding-reference packs get a 3,072-token output budget a case; other packs keep the profile and limits',
  SLOW_HOST,
  async () => {
    const { modelLimits, modelProfile, commonPacks } = await import('../tools/gauntlet.mjs');
    const examples = 'node_modules/@voidbrain/gauntlet-protocol/examples/';
    const profile = JSON.parse(readFileSync(examples + 'profiles/gemma4-12b.json', 'utf8'));
    const slow = JSON.parse(readFileSync(examples + 'limits-slow-host.json', 'utf8'));
    const pack = (id) => /** @type {CommonPack} */ (commonPacks().find((p) => p.pack.id === id)).pack;
    // Owner decision 2026-11-26, "Raise the output limit for the coding packs ok": the profile's 2,048 cut every reply.
    const coding = pack('coding');
    assert.equal(modelProfile(coding, profile).maxOutputTokens, 3072);
    assert.equal(modelProfile(coding, profile).context, profile.context);
    assert.equal(modelLimits(coding).outputTokens, 3072 * coding.cases.length);
    assert.equal(modelLimits(coding).caseMs, slow.caseMs);
    // Every other pack, embedded and cad-3d included, keeps the profile unchanged and the earlier limits.
    for (const id of ['embedded', 'cad-3d', 'logic-math', 'multi-step-agent']) {
      assert.deepEqual(modelProfile(pack(id), profile), profile, id);
      assert.notEqual(modelLimits(pack(id)).outputTokens, 3072 * pack(id).cases.length, id);
    }
    // The join, run side: `model-run` hands the runner the raised profile and the matching suite budget for coding only.
    const dir = mkdtempSync(join(realpathSync(tmpdir()), 'nerv-gauntlet-coding-tokens-'));
    const previousLedger = process.env.NERV_GAUNTLET_LEDGER;
    process.env.NERV_GAUNTLET_LEDGER = join(dir, 'ledger.json');
    try {
      const seen = {};
      const services = {
        execute: async (selected, used, limits) => {
          seen[selected.id] = { maxOutputTokens: used.maxOutputTokens, outputTokens: limits.outputTokens };
          throw Error('stop before any model call');
        },
      };
      for (const id of ['coding', 'embedded'])
        await assert.rejects(
          main(
            [
              'model-run',
              '--pack=' + id,
              '--profile=' + examples + 'profiles/gemma4-12b.json',
              '--execute',
              '--allow-models',
              '--out=' + join(dir, id + '.json'),
            ],
            services,
          ),
          /stop before any model call/,
        );
      assert.deepEqual(seen.coding, { maxOutputTokens: 3072, outputTokens: 3072 * coding.cases.length });
      assert.equal(seen.embedded.maxOutputTokens, profile.maxOutputTokens);
      // The join, ledger side: `pending` checks coding results against the same raised profile, so a coding result
      // recorded at 3,072 is covered, and one recorded at the profile's own 2,048 is pending again.
      const { caseHash } = await import('@voidbrain/gauntlet-protocol');
      const { caseSourceKey, pending } = await import('../tools/gauntlet.mjs');
      const entries = (used) =>
        coding.cases.map((c) => ({
          pack: coding.id,
          packVersion: coding.version,
          case: c.id,
          caseHash: caseHash(c),
          profileHash: hash(used),
          status: 'failed',
          reportHash: 'c'.repeat(64),
          finished: '2026-11-26T00:00:00.000Z',
          modelDigest: null,
          runtimeHash: null,
          scenarioHash: null,
          sourceKey: caseSourceKey(coding, c.id),
        }));
      const codingPending = (used) => {
        writeFileSync(
          /** @type {string} */ (process.env.NERV_GAUNTLET_LEDGER),
          JSON.stringify({ schemaVersion: 2, entries: entries(used) }),
        );
        return pending({ profile }).filter((p) => p.pack === 'coding').length;
      };
      assert.equal(codingPending(modelProfile(coding, profile)), 0);
      assert.equal(codingPending(profile), coding.cases.length);
    } finally {
      if (previousLedger === undefined) delete process.env.NERV_GAUNTLET_LEDGER;
      else process.env.NERV_GAUNTLET_LEDGER = previousLedger;
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test(
  'F-120-T02: seven owner-accepted system-pack cases match suite files, minimumTests, deterministic grader, index and pending lifecycle',
  SLOW_HOST,
  async () => {
    const { readSystemPackWithInputs } = await import('../tools/gauntlet.mjs');
    const { caseHash } = await import('@voidbrain/gauntlet-protocol');
    const pack = readSystemPackWithInputs().pack;
    const currentSuite = readSuite();
    const registry = validateRegistry(
      JSON.parse(readFileSync('evals/gauntlet/runners.json', 'utf8')),
      resolve('evals/gauntlet'),
    );
    /** @type {[id: string, area: string, files: string[], minimumTests: number][]} */
    const expected = [
      ['scheduling-reminders', 'scheduling-time', ['test/core.test.ts', 'test/f046-existing-check.test.ts'], 13],
      [
        'memory-and-chronicle',
        'conversation-memory',
        ['test/memory.test.ts', 'test/persona.test.ts', 'test/chronicle.test.ts', 'test/milestones.test.ts'],
        24,
      ],
      ['pilot-routing', 'tools', ['test/pilots.test.ts', 'test/consultant.test.ts', 'test/pilot-model.test.ts'], 24],
      [
        'tool-contracts',
        'tools',
        ['test/mcp.test.ts', 'test/tool-listing.test.ts', 'test/read-tool-shapes.test.ts', 'test/packs.test.ts'],
        22,
      ],
      ['external-project-intake', 'research', ['test/quarantine.test.ts', 'test/provenance.test.ts'], 11],
      [
        'federated-handoff',
        'distributed-coordination',
        ['test/whole-job-handoff.test.ts', 'test/operator-directory.test.ts'],
        8,
      ],
      ['coding-jobs', 'security-permissions', ['test/coding-job.test.ts'], 7],
    ];
    const index = readFileSync('docs/test-capability-index.md', 'utf8');
    for (const [id, area, files, minTests] of expected) {
      const c = pack.cases.find((x) => x.id === id);
      assert.ok(c, `missing system-v1 case ${id}`);
      assert.equal(c.area, area, id);
      assert.equal(c.layer, 'system', id);
      assert.equal(c.expensive, false, id);
      assert.equal(registry.runners[/** @type {string} */ (c.runner)]?.allowModels, false, id);
      const group = currentSuite.groups.find((g) => g.id === id);
      assert.ok(group, `missing suite group ${id}`);
      assert.deepEqual(group.files, files, id);
      assert.equal(group.minimumTests, minTests, id);
      assert.match(index, new RegExp(`nerv-system-flows@${pack.version.replaceAll('.', '\\.')} / ${id}`));

      const mk = (counts) =>
        normalize(
          {
            schemaVersion: 1,
            mode: 'scripted-control-flow',
            suite: currentSuite.id,
            sourceStable: true,
            complete: false,
            selection: { groups: [id], notRunGroups: currentSuite.groups.filter((g) => g.id !== id).map((g) => g.id) },
            revision: { inputs: { 'evals/suite.json': 'fixture' } },
            results: [{ id, iteration: 1, status: 'passed', exitCode: 0, error: null, counts }],
          },
          id,
          currentSuite,
        );
      assert.equal(mk({ tests: minTests, passed: minTests, failed: 0, skipped: 0 }).results[0].status, 'passed', id);
      assert.equal(mk({ tests: minTests - 1, passed: minTests - 1, failed: 0, skipped: 0 }).complete, false, id);
      assert.equal(mk({ tests: minTests, passed: minTests - 1, failed: 0, skipped: 1 }).complete, false, id);
    }
    // F-120-T12: 0.12.0's scheduling-time (12) and research (8) packs join the one system case each.
    assert.match(index, /scheduling-time: 13 mapped cases/);
    assert.match(index, /research: 9 mapped cases/);
    assert.equal((await main(['index', '--check'])).indexCurrent, true);

    // Per-case inputs keep pilot-routing and tool-contracts independent.
    const rawSystem = JSON.parse(readFileSync('evals/gauntlet/system-v1.json', 'utf8'));
    const baseInputs = {
      'evals/suite.json': 's1',
      'evals/gauntlet/system-v1.json': 'v1',
      'src/pilots.ts': 'p1',
      'src/packs.ts': 'k1',
    };
    assert.notEqual(
      systemSourceKey(rawSystem, 'pilot-routing', { ...baseInputs, 'src/pilots.ts': 'p2' }),
      systemSourceKey(rawSystem, 'pilot-routing', baseInputs),
    );
    assert.equal(
      systemSourceKey(rawSystem, 'tool-contracts', { ...baseInputs, 'src/pilots.ts': 'p2' }),
      systemSourceKey(rawSystem, 'tool-contracts', baseInputs),
    );
    assert.notEqual(
      systemSourceKey(rawSystem, 'tool-contracts', { ...baseInputs, 'src/packs.ts': 'k2' }),
      systemSourceKey(rawSystem, 'tool-contracts', baseInputs),
    );
    assert.equal(
      systemSourceKey(rawSystem, 'pilot-routing', { ...baseInputs, 'src/packs.ts': 'k2' }),
      systemSourceKey(rawSystem, 'pilot-routing', baseInputs),
    );

    // Cases show pending against an empty ledger until recorded at their current sourceKey.
    const dir = mkdtempSync(join(realpathSync(tmpdir()), 'nerv-gauntlet-f120-t02-'));
    const tempLedger = join(dir, 'ledger.json');
    try {
      const { withGauntletSettings } = await import('../tools/gauntlet.mjs');
      await withGauntletSettings({ NERV_GAUNTLET_LEDGER: tempLedger }, async () => {
        const before = (await main(['pending'])).pendingLines;
        for (const [id] of expected) assert.ok(before.includes(`nerv-system-flows/${id} (new)`), id);
        const inputs = sourceInputs(); // B-444-T14: one reading of the source tree for every entry.
        writeFileSync(
          tempLedger,
          JSON.stringify({
            schemaVersion: 2,
            entries: expected.map(([id]) => {
              const c = /** @type {import('@voidbrain/gauntlet-protocol').Case} */ (
                pack.cases.find((x) => x.id === id)
              );
              return {
                pack: pack.id,
                packVersion: pack.version,
                case: id,
                caseHash: caseHash(c),
                profileHash: null,
                status: 'passed',
                reportHash: 'd'.repeat(64),
                finished: '2026-11-26T00:00:00.000Z',
                modelDigest: null,
                runtimeHash: null,
                scenarioHash: null,
                sourceKey: systemSourceKey(pack, id, inputs),
              };
            }),
          }),
        );
        const after = (await main(['pending'])).pendingLines;
        for (const [id] of expected) assert.ok(!after.some((l) => l.startsWith(`nerv-system-flows/${id} `)), id);
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
