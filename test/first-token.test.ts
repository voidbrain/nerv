import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FIRST_TOKEN_SAMPLES, FirstTokenSeries, wasLoaded } from '../src/first-token.ts';
import { ProcessClient } from '../src/process-client.ts';
import { Runtime } from '../src/runtime.ts';

const MODEL = 'neutral-fixture:7b';
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

test('F-144-T05: medians cold and warm per model, bounded, and "no data yet" when empty', () => {
  const series = new FirstTokenSeries();
  assert.equal(series.summary(), 'no data yet');
  for (const ms of [4000, 3000, 5000]) series.record(MODEL, false, ms);
  for (const ms of [200, 400]) series.record(MODEL, true, ms);
  assert.deepEqual(series.summary(), {
    [MODEL]: { cold: { medianMs: 4000, samples: 3 }, warm: { medianMs: 300, samples: 2 } },
  });
  for (let i = 0; i < FIRST_TOKEN_SAMPLES + 10; i++) series.record(MODEL, true, 100);
  assert.deepEqual((series.summary() as Record<string, { warm: unknown }>)[MODEL]!.warm, {
    medianMs: 100,
    samples: FIRST_TOKEN_SAMPLES,
  });
});

test('F-144-T05: a call is warm within the keep-alive of the last one, cold after it, unknown before the first', () => {
  const now = Date.parse('2026-03-14T10:30:00Z');
  assert.equal(wasLoaded(undefined, '30m', now), undefined);
  assert.equal(wasLoaded(now - 29 * 60_000, '30m', now), true);
  assert.equal(wasLoaded(now - 31 * 60_000, '30m', now), false);
  assert.equal(wasLoaded(now - 2 * 3_600_000, '90s', now), false);
  assert.equal(wasLoaded(now - 48 * 3_600_000, -1, now), true);
});

/** A stand-in for Ollama that streams its reply after a pause. */
async function fakeOllama(delayMs: number) {
  const server = createServer(async (req, res) => {
    for await (const _ of req);
    res.setHeader('content-type', 'text/event-stream');
    await wait(delayMs);
    res.write(`data: ${JSON.stringify({ model: MODEL, choices: [{ delta: { content: 'ok' } }] })}\n\n`);
    res.end(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
    close: () => new Promise((done) => server.close(done)),
  };
}

test('F-144-T05 the join: streamed local calls are timed to their first part in the brain, with no prompt text', async () => {
  const ollama = await fakeOllama(120);
  const home = mkdtempSync(join(tmpdir(), 'nerv-first-token-'));
  writeFileSync(
    join(home, 'config.json'),
    JSON.stringify({ models: { local: { baseUrl: ollama.url, model: MODEL } } }),
  );
  const brain = new ProcessClient(new URL('../src/brain-process.ts', import.meta.url), [home], 'brain', 8000);
  const ask = () =>
    brain.call('model.complete', { system: 'x', prompt: 'a neutral fixture question', privacy: 'local-only' }, 8000);
  const firstToken = async () =>
    ((await brain.call('runtime.ping')) as { firstToken: unknown }).firstToken as
      'no data yet' | Record<string, { cold: { samples: number }; warm: { medianMs: number; samples: number } }>;
  try {
    await ask();
    assert.equal(
      await firstToken(),
      'no data yet',
      'the first call since the brain started cannot tell cold from warm',
    );
    await ask();
    await ask();
    const summary = await firstToken();
    assert.notEqual(summary, 'no data yet');
    const entry = (summary as Exclude<typeof summary, string>)[MODEL]!;
    assert.deepEqual([entry.cold.samples, entry.warm.samples], [0, 2]);
    assert.ok(entry.warm.medianMs >= 100, 'measured to the first streamed part, not the request start');
    assert.doesNotMatch(JSON.stringify(summary), /neutral fixture question/);
  } finally {
    await brain.close();
    await ollama.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test('F-144-T05: doctor reports "no data yet" before any local call', { timeout: 20000 }, async () => {
  const home = mkdtempSync(join(tmpdir(), 'nerv-first-token-doctor-'));
  writeFileSync(
    join(home, 'config.json'),
    JSON.stringify({ models: { local: { baseUrl: 'http://127.0.0.1:9/v1', model: MODEL } } }),
  );
  const runtime = new Runtime(join(home, 'nerv.sqlite'), undefined, home);
  try {
    await runtime.ready();
    assert.equal(((await runtime.doctor()) as { firstToken: unknown }).firstToken, 'no data yet');
  } finally {
    await runtime.close();
    rmSync(home, { recursive: true, force: true });
  }
});
