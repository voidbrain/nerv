// F-144-T06: during an image run (Gauntlet's ComfyUI runner, which unloads Ollama's models first) NERV neither loads
// nor warms the local model, and tries again when the run ends, for a bounded time. Invented model names only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { comfyBusy, warmModel, warmWhenFree, type WarmOutcome } from '../src/model-warmup.ts';

async function serve(handler: (path: string) => unknown) {
  const seen: string[] = [];
  const server = createServer((req, res) => {
    seen.push(req.url ?? '');
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(handler(req.url ?? '')));
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return {
    seen,
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () => new Promise((done) => server.close(done)),
  };
}

test('F-144-T06: ComfyUI with a job running or queued is an image run; stopped or idle is not', async () => {
  let queue = { queue_running: [['job-1']], queue_pending: [] as unknown[] };
  const comfy = await serve(() => queue);
  try {
    assert.equal(await comfyBusy(comfy.url), true);
    queue = { queue_running: [], queue_pending: [['job-2']] };
    assert.equal(await comfyBusy(comfy.url), true);
    queue = { queue_running: [], queue_pending: [] };
    assert.equal(await comfyBusy(comfy.url), false);
    assert.deepEqual(comfy.seen, ['/queue', '/queue', '/queue']);
  } finally {
    await comfy.close();
  }
  assert.equal(await comfyBusy('http://127.0.0.1:9'), false, 'nothing listening: no image run');
});

test('F-144-T06: during an image run the warm-up loads nothing', async () => {
  const ollama = await serve((path) => (path === '/api/ps' ? { models: [] } : { done: true }));
  try {
    const target = { baseUrl: ollama.url + '/v1', model: 'neutral:7b', keepAlive: '30m' as const };
    assert.equal(
      await warmModel(
        target,
        () => false,
        5000,
        async () => true,
      ),
      'image-run',
    );
    assert.deepEqual(ollama.seen, [], 'not even /api/ps');
    assert.equal(
      await warmModel(
        target,
        () => false,
        5000,
        async () => false,
      ),
      'warmed',
    );
    assert.deepEqual(ollama.seen, ['/api/ps', '/api/generate']);
  } finally {
    await ollama.close();
  }
});

test('F-144-T06: a warm-up held by an image run tries again each minute until the run ends, at most 30 minutes', async () => {
  const slept: number[] = [];
  const sleep = async (ms: number) => void slept.push(ms);
  const answers: WarmOutcome[] = ['image-run', 'image-run', 'warmed'];
  assert.equal(await warmWhenFree(async () => answers.shift()!, sleep), 'warmed');
  assert.deepEqual(slept, [60_000, 60_000]);
  slept.length = 0;
  assert.equal(await warmWhenFree(async () => 'image-run', sleep), 'image-run', 'still running after 30 minutes');
  assert.equal(slept.length, 30);
  slept.length = 0;
  assert.equal(await warmWhenFree(async () => 'resident', sleep), 'resident');
  assert.deepEqual(slept, [], 'any other outcome ends at once');
});
