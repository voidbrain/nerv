// F-185-T03: a runner proposed from evidence: the F-155 selector over the Gauntlet `coding` pack picks the cheapest
// model passing at the owner's threshold, and its route names the runner. It writes nothing: the owner's card does.
// Neutral invented data.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { parseRunnerSuggestRequest, suggestRunners, suggestRunnersFromEvidence } from '../src/step-runner.ts';
import type { ChoiceCandidate, LedgerRow } from '../src/pilot-model-choice.ts';
import { Runtime } from '../src/runtime.ts';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';
import { builtinTools, execute, toolDocs, type ReminderBackend } from '../src/executors.ts';

const NOW = '2026-12-13T10:00:00.000Z';
const local: ChoiceCandidate = { model: 'coder:30b', route: 'local', digest: 'coder:30b', paramsMillions: 30 };
const claude: ChoiceCandidate = {
  model: 'claude-sonnet-5-5',
  route: 'cloud',
  digest: 'claude-sonnet-5-5',
  price: { model: 'claude-sonnet-5-5', route: 'cloud', input: 3, output: 15 } as ChoiceCandidate['price'],
};
const other: ChoiceCandidate = {
  model: 'other-cloud',
  route: 'cloud',
  digest: 'other-cloud',
  price: { model: 'other-cloud', route: 'cloud', input: 1, output: 1 } as ChoiceCandidate['price'],
};
const runs = (digest: string, passed: number, failed: number, finished = '2026-12-10T08:00:00.000Z'): LedgerRow[] => [
  ...Array.from({ length: passed }, () => ({ pack: 'coding', status: 'passed', finished, modelDigest: digest })),
  ...Array.from({ length: failed }, () => ({ pack: 'coding', status: 'failed', finished, modelDigest: digest })),
];
const refs = ['alpha:F-001-T01', 'alpha:F-001-T02'];
const base = { threshold: 0.8, maxAgeDays: 30, now: NOW };

describe('F-185-T03 a runner proposed from the coding pack', () => {
  it('a local model passing proposes opencode-local for every step, with the evidence line', () => {
    const out = suggestRunners(refs, { ...base, candidates: [local, claude], entries: runs('coder:30b', 9, 1) });
    assert.ok(out.ok);
    const evidence =
      'coding pack: coder:30b 0.90, 2026-12-10, pilot-choice table; the same for every step until steps carry a tier';
    assert.deepEqual(out.runners, [
      { ref: 'alpha:F-001-T01', runner: 'opencode-local', evidence },
      { ref: 'alpha:F-001-T02', runner: 'opencode-local', evidence },
    ]);
  });

  it('only a Claude model passing proposes claude; another cloud winner proposes nothing and says why', () => {
    const c = suggestRunners(refs.slice(0, 1), {
      ...base,
      candidates: [local, claude],
      entries: [...runs('coder:30b', 1, 9), ...runs('claude-sonnet-5-5', 10, 0)],
    });
    assert.ok(c.ok);
    assert.equal(c.runners[0]!.runner, 'claude');
    assert.match(c.runners[0]!.evidence, /^coding pack: claude-sonnet-5-5 1\.00, 2026-12-10/);
    const o = suggestRunners(refs, { ...base, candidates: [other], entries: runs('other-cloud', 10, 0) });
    assert.deepEqual(o, { ok: false, message: 'other-cloud passes the coding pack, but no runner runs it.' });
  });

  it('nothing passing proposes nothing with the reason; a run older than the age limit is not evidence', () => {
    const none = suggestRunners(refs, { ...base, candidates: [local], entries: runs('coder:30b', 1, 9) });
    assert.equal(none.ok, false);
    assert.match(
      !none.ok ? none.message : '',
      /^No runner to propose: no candidate passes coding at 80% — coder:30b: 1\/10 passes/,
    );
    const old = suggestRunners(refs, {
      ...base,
      candidates: [local],
      entries: runs('coder:30b', 10, 0, '2026-11-01T08:00:00.000Z'),
    });
    assert.equal(old.ok, false);
    assert.match(!old.ok ? old.message : '', /coder:30b: stale ledger entry/);
  });

  it("F-185-T28: the answer counts the winner's fresh coding cases; no coding run at all says noRuns", () => {
    const out = suggestRunners(refs, {
      ...base,
      candidates: [local, claude],
      entries: [...runs('coder:30b', 9, 1), ...runs('coder:30b', 0, 3, '2026-11-01T08:00:00.000Z')],
    });
    assert.ok(out.ok);
    assert.deepEqual([out.passed, out.cases], [9, 10]);
    const empty = suggestRunners(refs, {
      ...base,
      candidates: [local],
      entries: [{ pack: 'embedded', status: 'passed', finished: NOW, modelDigest: 'coder:30b' }],
    });
    assert.deepEqual(empty, { ok: false, message: 'No Gauntlet runs yet on the coding pack.', noRuns: true });
    const failing = suggestRunners(refs, { ...base, candidates: [local], entries: runs('coder:30b', 1, 9) });
    assert.equal(!failing.ok && failing.noRuns, undefined, 'runs that do not pass are evidence, not none');
  });

  it('takes 1 to 50 distinct step refs and refuses anything else', () => {
    assert.deepEqual(parseRunnerSuggestRequest({ refs }), { refs });
    for (const bad of [{ refs: [] }, { refs: ['alpha:F-001'] }, { refs: [refs[0], refs[0]] }, { refs, x: 1 }, null])
      assert.throws(() => parseRunnerSuggestRequest(bad), Error);
  });
});

describe('F-185-T03 the join: HTTP -> Runtime.suggestRunners -> the Gauntlet ledger and profiles', () => {
  it('reads the ledger the install names and answers with the runner and evidence; a missing ledger is said', async () => {
    const home = mkdtempSync(join(tmpdir(), 'nerv-runner-suggest-'));
    const profiles = join(home, 'gauntlet', 'profiles');
    mkdirSync(profiles, { recursive: true });
    const profile = { schemaVersion: 1, id: 'coder', model: 'coder:30b' };
    writeFileSync(join(profiles, 'coder.json'), JSON.stringify(profile));
    const hash = createHash('sha256').update(JSON.stringify(profile)).digest('hex');
    const finished = new Date(Date.now() - 86_400_000).toISOString();
    const ledger = join(home, 'gauntlet', 'ledger.json');
    writeFileSync(
      ledger,
      JSON.stringify({
        schemaVersion: 2,
        entries: ['c1', 'c2'].map((c) => ({ pack: 'coding', case: c, profileHash: hash, status: 'passed', finished })),
      }),
    );
    const saved = process.env.NERV_GAUNTLET_LEDGER;
    const store = new Store(':memory:', undefined, { home });
    Object.assign(store, { suggestRunners: Runtime.prototype.suggestRunners.bind({ home } as Runtime) });
    const token = 's'.repeat(32);
    const server = makeServer(store, token, { language: 'en', timeZone: 'Europe/Rome' });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', () => done()));
    const origin = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`;
    const ask = async (body: unknown) => {
      const res = await fetch(origin + '/api/live-index/runners/suggest', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      return { status: res.status, data: (await res.json()) as Record<string, unknown> };
    };
    try {
      process.env.NERV_GAUNTLET_LEDGER = ledger;
      assert.deepEqual((await ask({ refs: ['alpha:F-001-T01'] })).data, {
        ok: true,
        runners: [
          {
            ref: 'alpha:F-001-T01',
            runner: 'opencode-local',
            evidence: `coding pack: coder:30b 1.00, ${finished.slice(0, 10)}, pilot-choice table; the same for every step until steps carry a tier`,
          },
        ],
        passed: 2,
        cases: 2,
      });
      assert.equal((await ask({ refs: [] })).status, 400);
      process.env.NERV_GAUNTLET_LEDGER = join(home, 'none.json');
      const missing = (await ask({ refs: ['alpha:F-001-T01'] })).data;
      assert.equal(missing.ok, false);
      assert.match(String(missing.message), /No Gauntlet ledger at/);
      assert.equal(missing.noRuns, true, 'F-185-T28: no ledger is no Gauntlet runs yet');
    } finally {
      if (saved === undefined) delete process.env.NERV_GAUNTLET_LEDGER;
      else process.env.NERV_GAUNTLET_LEDGER = saved;
      await new Promise<void>((done) => {
        server.close(() => done());
        server.closeAllConnections();
      });
      store.close();
      rmSync(home, { recursive: true, force: true });
    }
  });
});

// F-185-T27: Misato's "propose a runner for nerv:F-101-T01" reads the same proposal through a planner read tool, which
// writes nothing; the owner's solution.runner_pr card does. Neutral invented data.
describe('F-185-T27 the planner reads the runner suggestion', () => {
  it('is a read tool that answers as the Workshop route does, and refuses a malformed request', async () => {
    const tool = builtinTools.find((t) => t.name === 'solution.runner_suggest');
    assert.equal(tool?.effect, 'read');
    assert.match(toolDocs.find((d) => d.name === 'solution.runner_suggest')?.about ?? '', /solution\.runner_pr/);
    const home = mkdtempSync(join(tmpdir(), 'nerv-runner-read-'));
    const profiles = join(home, 'gauntlet', 'profiles');
    mkdirSync(profiles, { recursive: true });
    const profile = { schemaVersion: 1, id: 'coder', model: 'coder:30b' };
    writeFileSync(join(profiles, 'coder.json'), JSON.stringify(profile));
    const hash = createHash('sha256').update(JSON.stringify(profile)).digest('hex');
    const finished = new Date(Date.now() - 86_400_000).toISOString();
    const ledger = join(home, 'gauntlet', 'ledger.json');
    writeFileSync(
      ledger,
      JSON.stringify({
        schemaVersion: 2,
        entries: ['c1', 'c2'].map((c) => ({ pack: 'coding', case: c, profileHash: hash, status: 'passed', finished })),
      }),
    );
    const saved = process.env.NERV_GAUNTLET_LEDGER;
    try {
      process.env.NERV_GAUNTLET_LEDGER = ledger;
      const backend = { home } as ReminderBackend;
      const refs = { refs: ['alpha:F-001-T01'] };
      const read = await execute(backend, 'solution.runner_suggest', refs);
      assert.deepEqual(read, await Runtime.prototype.suggestRunners.call({ home } as Runtime, refs));
      assert.equal((read as { ok: boolean }).ok, true);
      assert.throws(() => execute(backend, 'solution.runner_suggest', { refs: [] }), /1 to 50 steps/);
      assert.throws(() => execute(backend, 'solution.runner_suggest', { refs: ['x'], runner: 'claude' }), /takes refs/);
    } finally {
      if (saved === undefined) delete process.env.NERV_GAUNTLET_LEDGER;
      else process.env.NERV_GAUNTLET_LEDGER = saved;
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('has Italian and English Gauntlet cases for Misato', () => {
    const cases = (
      JSON.parse(readFileSync('evals/gauntlet/nerv-planner-v1.cases.json', 'utf8')) as {
        cases: { language: string; expected: { tool?: string; args?: unknown } }[];
      }
    ).cases.filter((c) => c.expected.tool === 'solution.runner_suggest');
    assert.deepEqual(cases.map((c) => c.language).sort(), ['en', 'it']);
  });
});

it('F-155-T13: a model whose coding run stopped partway is not suggested as a runner', () => {
  const home = mkdtempSync(join(tmpdir(), 'nerv-suggest-partial-'));
  const saved = process.env.NERV_GAUNTLET_LEDGER;
  try {
    mkdirSync(join(home, 'profiles'));
    const profile = { schemaVersion: 1, id: 'c', model: 'coder:30b' };
    writeFileSync(join(home, 'profiles', 'c.json'), JSON.stringify(profile));
    const profileHash = createHash('sha256').update(JSON.stringify(profile)).digest('hex');
    const entries = ['passed', 'timeout', 'timeout'].map((status, i) => ({
      pack: 'coding',
      case: `c${i}`,
      profileHash,
      status,
      finished: '2026-12-10T08:00:00.000Z',
    }));
    process.env.NERV_GAUNTLET_LEDGER = join(home, 'ledger.json');
    writeFileSync(process.env.NERV_GAUNTLET_LEDGER, JSON.stringify({ schemaVersion: 2, entries }));
    const out = suggestRunnersFromEvidence({ refs: refs.slice(0, 1) }, undefined, new Date(NOW));
    assert.equal(out.ok, false);
    assert.match(out.ok ? '' : out.message, /coder:30b: incomplete run, 1 of 3 cases/);
  } finally {
    if (saved === undefined) delete process.env.NERV_GAUNTLET_LEDGER;
    else process.env.NERV_GAUNTLET_LEDGER = saved;
    rmSync(home, { recursive: true, force: true });
  }
});
