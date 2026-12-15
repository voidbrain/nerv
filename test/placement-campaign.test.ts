import assert from 'node:assert/strict';
import test from 'node:test';
import { toolDocs } from '../src/executors.ts';
import { misatoAsk } from '../src/misato.ts';
import { WORKER_MAX_INFER_PROMPT_BYTES, WORKER_MAX_INFER_SYSTEM_BYTES } from '../src/model.ts';
import { PLACEMENT_PROBE_TEMPLATE_TOKENS, placementProbe } from '../src/placement-campaign.ts';
import { makeServer } from '../src/server.ts';

/** Misato's own ask for a neutral request: a system message of about 17,600 characters (F-006-T27). */
const misato = () =>
  misatoAsk(
    {
      request: 'Remind me to water the plants tomorrow at 9.',
      history: [],
      tools: toolDocs,
      now: '2031-01-01T10:00:00Z',
      timeZone: 'Europe/Rome',
    },
    'local',
  );

test('placement probes keep P2 local and P3 remote without execution fallback', () => {
  const p2 = placementProbe({ placement: 'P2', prompt: 'Return READY.' });
  assert.deepEqual(p2.orchestration, {
    privacy: 'local-only',
    route: 'local',
    waitBudgetMs: 0,
    maxAttempts: 1,
    maxOutputTokens: 512,
    // B-131: the total covers the probe's input bound (13 bytes + template allowance) and its 512 output tokens.
    maxTotalTokens: 13 + PLACEMENT_PROBE_TEMPLATE_TOKENS + 512,
    maxDelegations: 1,
    delegationDepth: 0,
  });
  const p3 = placementProbe({ placement: 'P3', prompt: 'Return READY.', endpoint: 'mac' });
  assert.equal(p3.orchestration.endpoint, 'mac');
  assert.equal(p3.orchestration.privacy, 'owner-bases');
  assert.equal(p3.orchestration.route, undefined);
  assert.equal(p3.orchestration.workerBaseId, undefined);
});

test('P4 has a bounded wait and malformed or expansive probes are refused', () => {
  const p4 = placementProbe({ placement: 'P4', prompt: 'Return READY.' });
  assert.equal(p4.orchestration.waitBudgetMs, 5_000);
  assert.equal(p4.timeoutMs, 20_000);
  assert.equal(p4.requestBudgetMs, 50_000);
  assert.throws(() => placementProbe({ placement: 'P4', prompt: '', endpoint: 'mac' }), /prompt/);
  assert.throws(() => placementProbe({ placement: 'P3', prompt: 'x', endpoint: 'https://host' }), /endpoint/);
  assert.throws(() => placementProbe({ placement: 'P2', prompt: 'x', extra: true }), /Unknown/);
});

test('a placement probe carries a Misato-sized system message as its own field, within validated limits (F-006-T27)', () => {
  const ask = misato();
  assert.ok(ask.system && ask.system.length > 16_000);
  const p3 = placementProbe({ placement: 'P3', endpoint: 'mac', system: ask.system, prompt: ask.prompt });
  assert.equal(p3.ask.system, ask.system);
  assert.equal(p3.ask.prompt, ask.prompt);
  assert.equal(placementProbe({ placement: 'P2', prompt: 'Return READY.' }).ask.system, undefined);
  // The limits are the remote inference contract's, counted in UTF-8 bytes like the receiver counts them.
  assert.ok(placementProbe({ placement: 'P3', system: 's'.repeat(WORKER_MAX_INFER_SYSTEM_BYTES), prompt: 'x' }));
  assert.throws(
    () => placementProbe({ placement: 'P3', system: 's'.repeat(WORKER_MAX_INFER_SYSTEM_BYTES + 1), prompt: 'x' }),
    /system/,
  );
  assert.throws(
    () => placementProbe({ placement: 'P3', system: 'é'.repeat(WORKER_MAX_INFER_SYSTEM_BYTES / 2 + 1), prompt: 'x' }),
    /system/,
  );
  assert.ok(placementProbe({ placement: 'P2', prompt: 'p'.repeat(WORKER_MAX_INFER_PROMPT_BYTES) }));
  assert.throws(
    () => placementProbe({ placement: 'P2', prompt: 'p'.repeat(WORKER_MAX_INFER_PROMPT_BYTES + 1) }),
    /prompt/,
  );
  assert.throws(() => placementProbe({ placement: 'P2', system: ' ', prompt: 'x' }), /system/);
  assert.throws(() => placementProbe({ placement: 'P2', system: 7, prompt: 'x' }), /system/);
});

test('the placement HTTP routes accept a Misato-sized probe and pass its system message to the run (F-006-T27)', async () => {
  const ask = misato();
  const seen: { prompt: string; system?: string }[] = [];
  const api = {
    selectExecution: async () => ({
      inference: { kind: 'remote', endpoint: 'mac', baseId: 'NERV-01', model: 'm' },
      worker: { kind: 'local', baseId: 'NERV-02' },
    }),
    runOrchestratedJob: async (input: { ask: { prompt: string; system?: string } }) => {
      seen.push(input.ask);
      return {
        selection: {
          inference: { kind: 'remote', endpoint: 'mac', baseId: 'NERV-01', model: 'm' },
          worker: { kind: 'local', baseId: 'NERV-02' },
        },
        inference: { model: 'm', text: '{}', stop: 'stop', truncated: false, durationMs: 1 },
        provenance: {
          executionBaseId: 'NERV-02',
          executionKind: 'local',
          inferenceBaseId: 'NERV-01',
          inferenceKind: 'remote',
          inferenceModel: 'm',
          endpoint: 'mac',
          privacy: 'owner-bases',
        },
      };
    },
  };
  const server = makeServer(api as never, 'x'.repeat(32));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert(address && typeof address === 'object');
  const call = (path: string, value: object) =>
    fetch(`http://127.0.0.1:${address.port}${path}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${'x'.repeat(32)}`, 'content-type': 'application/json' },
      body: JSON.stringify(value),
    });
  try {
    const probe = { placement: 'P3', endpoint: 'mac', system: ask.system, prompt: ask.prompt };
    assert.equal((await call('/api/placement/plan', probe)).status, 200);
    const run = await call('/api/placement/run', { ...probe, confirmExecute: true });
    assert.equal(run.status, 200, await run.clone().text());
    assert.deepEqual(seen, [{ prompt: ask.prompt, system: ask.system, maxTokens: 512, temperature: 0 }]);
    // A body beyond what the largest valid probe can encode is still refused before parsing.
    const huge = await call('/api/placement/run', { ...probe, prompt: 'p'.repeat(200_000), confirmExecute: true });
    assert.equal(huge.status, 400);
    assert.equal(seen.length, 1);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("Misato's system message with every tool doc leaves at least 2,000 bytes under the remote limit (B-420)", () => {
  // Every subject read: the largest system message a remote Misato ask can carry. The margin is room for the next tools.
  const bytes = Buffer.byteLength(misato().system ?? '', 'utf8');
  assert.ok(
    WORKER_MAX_INFER_SYSTEM_BYTES - bytes >= 2_000,
    `system message is ${bytes} bytes: ${WORKER_MAX_INFER_SYSTEM_BYTES - bytes} under ${WORKER_MAX_INFER_SYSTEM_BYTES}`,
  );
});

test("Misato's largest system message, with a clarification, Italian and a persona name, stays 1,250 bytes under the limit (B-420)", () => {
  // A skill offers only its own read tools, so the largest message is this one, with every tool doc and no skill.
  // 1,250 is a margin, not a limit (coordinator, 2026-12-15): with #1764, #1770 and #1777 it is 1,355; B-420-T02 stops the growth.
  const ask = misatoAsk(
    {
      request: 'sì, alle 9',
      history: [],
      tools: toolDocs,
      clarification: true,
      context: [{ request: 'ricordami di annaffiare le piante', reply: 'A che ora?' }],
      language: 'it',
      personaName: 'é'.repeat(40), // the longest name a persona config accepts, two bytes a character
      now: '2031-01-01T10:00:00Z',
      timeZone: 'Europe/Rome',
    },
    'local',
  );
  const bytes = Buffer.byteLength(ask.system ?? '', 'utf8');
  assert.ok(
    WORKER_MAX_INFER_SYSTEM_BYTES - bytes >= 1_250,
    `system message is ${bytes} bytes: ${WORKER_MAX_INFER_SYSTEM_BYTES - bytes} under ${WORKER_MAX_INFER_SYSTEM_BYTES}`,
  );
});

test('a placement probe total budget covers its input bound and its output, within the orchestration ceiling (B-131)', () => {
  const ask = misato();
  const bytes = Buffer.byteLength(ask.prompt, 'utf8') + Buffer.byteLength(ask.system ?? '', 'utf8');
  const sized = placementProbe({
    placement: 'P3',
    endpoint: 'mac',
    system: ask.system,
    prompt: ask.prompt,
    maxOutputTokens: 2048,
  });
  assert.equal(sized.orchestration.maxOutputTokens, 2048);
  assert.equal(sized.ask.maxTokens, 2048);
  assert.equal(sized.orchestration.maxTotalTokens, bytes + PLACEMENT_PROBE_TEMPLATE_TOKENS + 2048);
  assert.ok(sized.orchestration.maxTotalTokens! > 2 * 2048);
  // The largest valid probe reaches the orchestration ceiling exactly, never beyond it.
  const largest = placementProbe({
    placement: 'P3',
    system: 's'.repeat(WORKER_MAX_INFER_SYSTEM_BYTES),
    prompt: 'p'.repeat(WORKER_MAX_INFER_PROMPT_BYTES),
    maxOutputTokens: 4096,
  });
  assert.equal(largest.orchestration.maxTotalTokens, 65_536);
});

test('placement HTTP plans without inference and runs only with explicit confirmation', async () => {
  let runs = 0;
  const api = {
    selectExecution: async () => ({
      inference: { kind: 'local', baseUrl: 'http://127.0.0.1:11434', model: 'm' },
      worker: { kind: 'local', baseId: 'NERV-02' },
    }),
    runOrchestratedJob: async () => {
      runs++;
      return {
        selection: {
          inference: { kind: 'remote', endpoint: 'mac', baseId: 'NERV-01', model: 'm' },
          worker: { kind: 'local', baseId: 'NERV-02' },
        },
        inference: {
          model: 'm',
          text: 'READY',
          stop: 'stop',
          truncated: false,
          usage: { inputTokens: 1, outputTokens: 1 },
          durationMs: 1,
        },
        provenance: {
          executionBaseId: 'NERV-02',
          executionKind: 'local',
          inferenceBaseId: 'NERV-01',
          inferenceKind: 'remote',
          inferenceModel: 'm',
          endpoint: 'mac',
          privacy: 'owner-bases',
        },
      };
    },
  };
  const server = makeServer(api as never, 'x'.repeat(32));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert(address && typeof address === 'object');
  const call = (path: string, value: object) =>
    fetch(`http://127.0.0.1:${address.port}${path}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${'x'.repeat(32)}`, 'content-type': 'application/json' },
      body: JSON.stringify(value),
    });
  try {
    const sessionOnly = await fetch(`http://127.0.0.1:${address.port}/api/placement/plan`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ placement: 'P2', prompt: 'READY' }),
    });
    assert.equal(sessionOnly.status, 401);
    assert.equal((await call('/api/placement/plan', { placement: 'P2', prompt: 'READY' })).status, 200);
    assert.equal(runs, 0);
    assert.equal((await call('/api/placement/run', { placement: 'P3', prompt: 'READY' })).status, 400);
    assert.equal(runs, 0);
    assert.equal(
      (await call('/api/placement/run', { placement: 'P3', prompt: 'READY', confirmExecute: true })).status,
      200,
    );
    assert.equal(runs, 1);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test(
  'a placement run longer than the server idle timeout but within its timeoutMs returns its result (B-119)',
  {
    timeout: 60_000,
  },
  async () => {
    // The run outlasts the server's 15 s default socket timeout but stays inside the probe's 30 s budget.
    const inferenceMs = 15_500;
    let budgetSeen: number | undefined;
    const api = {
      runOrchestratedJob: async (input: { timeoutMs: number }) => {
        budgetSeen = input.timeoutMs;
        await new Promise((resolve) => setTimeout(resolve, inferenceMs));
        return {
          selection: {
            inference: { kind: 'remote', endpoint: 'mac', baseId: 'NERV-01', model: 'm' },
            worker: { kind: 'local', baseId: 'NERV-02' },
          },
          inference: {
            model: 'm',
            text: 'READY',
            stop: 'stop',
            truncated: false,
            usage: { inputTokens: 1, outputTokens: 1 },
            durationMs: inferenceMs,
          },
          provenance: {
            executionBaseId: 'NERV-02',
            executionKind: 'local',
            inferenceBaseId: 'NERV-01',
            inferenceKind: 'remote',
            inferenceModel: 'm',
            endpoint: 'mac',
            privacy: 'owner-bases',
          },
        };
      },
    };
    const server = makeServer(api as never, 'x'.repeat(32));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    assert(address && typeof address === 'object');
    try {
      const res = await fetch(`http://127.0.0.1:${address.port}/api/placement/run`, {
        method: 'POST',
        headers: { authorization: `Bearer ${'x'.repeat(32)}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          placement: 'P3',
          prompt: 'Return READY.',
          endpoint: 'mac',
          timeoutMs: 30_000,
          confirmExecute: true,
        }),
        signal: AbortSignal.timeout(45_000),
      });
      assert.equal(res.status, 200);
      const value = (await res.json()) as { inference: { text: string } };
      assert.equal(value.inference.text, 'READY');
      assert.equal(budgetSeen, 30_000);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  },
);
