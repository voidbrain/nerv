import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProcessClient } from '../src/process-client.ts';
import { Runtime } from '../src/runtime.ts';

const MODEL = 'neutral-fixture:7b';
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
async function until(check: () => boolean) {
  const deadline = Date.now() + 8000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('Warm-up condition timed out');
    await wait(10);
  }
}

/** A stand-in for Ollama: `/api/ps`, a prompt-less `/api/generate` load, and a chat call held until released. */
async function fakeOllama(resident = false) {
  const seen: { path: string; body: string }[] = [];
  let release!: () => void;
  const held = new Promise<void>((done) => (release = done));
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    seen.push({ path: req.url ?? '', body });
    res.setHeader('content-type', 'application/json');
    if (req.url === '/api/ps') res.end(JSON.stringify({ models: resident ? [{ name: MODEL, model: MODEL }] : [] }));
    else if (req.url === '/api/generate') {
      await wait(50);
      res.end(JSON.stringify({ model: MODEL, done: true, done_reason: 'load' }));
    } else if (req.url === '/v1/chat/completions') {
      await held;
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'ok' } }] }));
    } else {
      res.statusCode = 404;
      res.end('{}');
    }
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return {
    seen,
    release,
    loads: () => seen.filter((s) => s.path === '/api/generate'),
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
    close: () => {
      release();
      server.closeAllConnections();
      return new Promise((done) => server.close(done));
    },
  };
}
function homeFor(baseUrl: string): string {
  const home = mkdtempSync(join(tmpdir(), 'nerv-warmup-'));
  writeFileSync(join(home, 'config.json'), JSON.stringify({ models: { local: { baseUrl, model: MODEL } } }));
  return home;
}
async function withBrain(baseUrl: string, run: (brain: ProcessClient) => Promise<void>) {
  const home = homeFor(baseUrl);
  const brain = new ProcessClient(new URL('../src/brain-process.ts', import.meta.url), [home], 'brain', 8000);
  try {
    await run(brain);
  } finally {
    await brain.close();
    rmSync(home, { recursive: true, force: true });
  }
}
const warm = (brain: ProcessClient) =>
  brain.call('model.warm', {}, 8000).then((r) => (r as { outcome: string }).outcome);

test('F-144-T03: the brain loads the model with no prompt and its keep_alive; two requests share one load', async () => {
  const ollama = await fakeOllama();
  try {
    await withBrain(ollama.url, async (brain) => {
      assert.deepEqual(await Promise.all([warm(brain), warm(brain)]), ['warmed', 'warmed']);
      assert.equal(ollama.loads().length, 1);
      assert.deepEqual(JSON.parse(ollama.loads()[0]!.body), { model: MODEL, keep_alive: '30m' });
    });
  } finally {
    await ollama.close();
  }
});

test('F-144-T03: a resident model is not loaded again; an unreachable Ollama is an outcome, not an error', async () => {
  const ollama = await fakeOllama(true);
  try {
    await withBrain(ollama.url, async (brain) => {
      assert.equal(await warm(brain), 'resident');
      assert.equal(ollama.loads().length, 0);
    });
  } finally {
    await ollama.close();
  }
  await withBrain('http://127.0.0.1:9/v1', async (brain) => assert.equal(await warm(brain), 'unreachable'));
});

test('F-144-T03: a warm-up never overlaps a live request on the model', async () => {
  const ollama = await fakeOllama();
  try {
    await withBrain(ollama.url, async (brain) => {
      const live = brain.call('model.complete', { system: 'x', prompt: 'ciao', privacy: 'local-only' }, 8000);
      await until(() => ollama.seen.some((s) => s.path === '/v1/chat/completions'));
      assert.equal(await warm(brain), 'busy');
      ollama.release();
      await live;
      assert.equal(ollama.loads().length, 0);
    });
  } finally {
    await ollama.close();
  }
});

/** A time zone whose local hour is far from midnight now, so "a minute from now" stays on the same local day. */
function zoneAwayFromMidnight(now: Date): string {
  return ['UTC', 'Etc/GMT-12', 'Etc/GMT+12'].find((timeZone) => {
    const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', hourCycle: 'h23' }).format(now));
    return hour >= 1 && hour <= 22;
  })!;
}

test(
  'F-144-T03 the join: the brief schedule warms the model through the service and the brain, once',
  { timeout: 20000 },
  async () => {
    const ollama = await fakeOllama();
    const home = homeFor(ollama.url);
    const runtime = new Runtime(join(home, 'nerv.sqlite'), undefined, home);
    try {
      await runtime.ready();
      const now = new Date();
      const timeZone = zoneAwayFromMidnight(now);
      // The brief is due at the start of the minute 70 seconds from now: 10 to 70 seconds away, inside the 90-second lead.
      const at = new Intl.DateTimeFormat('en-GB', {
        timeZone,
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      }).format(new Date(now.getTime() + 70_000));
      runtime.startBrief(() => ({ at, timeZone, language: 'en' }), undefined, 20);
      await until(() => ollama.loads().length > 0);
      await wait(200);
      assert.equal(ollama.loads().length, 1, 'one warm-up per brief, not one per tick');
      assert.equal((await runtime.inboxPage(0, 20)).items.length, 0, 'the brief itself is not due yet');
    } finally {
      await runtime.close();
      await ollama.close();
      rmSync(home, { recursive: true, force: true });
    }
  },
);
