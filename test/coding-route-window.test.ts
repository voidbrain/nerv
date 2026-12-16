import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { codingContextWindow, KNOWN_CODING_WINDOWS } from '../src/coding-route-window.ts';
import { readConfig } from '../src/config.ts';

const OLLAMA = 'http://127.0.0.1:11434/v1';
/** A fake Ollama /api/show that reports a context length for one model only. */
const show =
  (model: string, contextLength: number, seen: string[] = [], parameters?: string): typeof fetch =>
  async (url, init) => {
    seen.push(String(url));
    const asked = (JSON.parse(String(init?.body)) as { model: string }).model;
    if (asked !== model) return new Response('{"error":"model not found"}', { status: 404 });
    return Response.json({
      ...(parameters === undefined ? {} : { parameters }),
      model_info: { 'general.architecture': 'qwen3moe', 'qwen3moe.context_length': contextLength },
    });
  };

describe('F-128-T04 a coding route context window (owner "c", 2026-12-15)', () => {
  it('takes the config.json value for the agent and model first', async () => {
    const window = await codingContextWindow('opencode', 'qwen3-coder:30b', {
      configured: { opencode: { 'qwen3-coder:30b': 65_536 } },
      ollamaUrl: OLLAMA,
      fetch: show('qwen3-coder:30b', 262_144),
    });
    assert.equal(window, 65_536);
    assert.equal(
      await codingContextWindow('claude', undefined, { configured: { claude: { default: 1_000_000 } } }),
      1_000_000,
      'an agent with no model reads its "default" entry',
    );
  });

  it("reads a local model's reported length from Ollama /api/show when config has none", async () => {
    const seen: string[] = [];
    const window = await codingContextWindow('opencode', 'qwen3-coder:30b', {
      configured: { opencode: { 'other:7b': 8_192 } },
      ollamaUrl: OLLAMA,
      fetch: show('qwen3-coder:30b', 262_144, seen),
    });
    assert.equal(window, 262_144);
    assert.deepEqual(seen, ['http://127.0.0.1:11434/api/show']);
    assert.equal(
      await codingContextWindow('opencode', 'missing:1b', { ollamaUrl: OLLAMA, fetch: show('qwen3-coder:30b', 1) }),
      undefined,
      'a model Ollama does not know has no window',
    );
    assert.equal(await codingContextWindow('opencode', 'qwen3-coder:30b', {}), undefined, 'no Ollama, no window');
  });

  it('takes the num_ctx Ollama serves the model with over its maximum context_length', async () => {
    const served = await codingContextWindow('opencode', 'qwen3-coder:30b', {
      ollamaUrl: OLLAMA,
      fetch: show(
        'qwen3-coder:30b',
        262_144,
        [],
        'temperature 0.7\nnum_ctx                        32768\nstop "<|im_end|>"',
      ),
    });
    assert.equal(served, 32_768);
    const noNumCtx = await codingContextWindow('opencode', 'qwen3-coder:30b', {
      ollamaUrl: OLLAMA,
      fetch: show('qwen3-coder:30b', 262_144, [], 'temperature 0.7'),
    });
    assert.equal(noNumCtx, 262_144, 'without num_ctx the reported maximum is the window');
  });

  it('a cancelled job stops the /api/show lookup at once', async () => {
    const controller = new AbortController();
    const hanging: typeof fetch = (_url, init) =>
      new Promise((_done, fail) => init?.signal?.addEventListener('abort', () => fail(new Error('aborted'))));
    const lookup = codingContextWindow('opencode', 'qwen3-coder:30b', {
      ollamaUrl: OLLAMA,
      fetch: hanging,
      signal: controller.signal,
    });
    controller.abort();
    assert.equal(await lookup, undefined);
  });

  it('gives claude, claude-sdk and codex their fixed known window', async () => {
    assert.equal(await codingContextWindow('claude', 'sonnet', {}), KNOWN_CODING_WINDOWS.claude);
    assert.equal(await codingContextWindow('claude-sdk', undefined, {}), KNOWN_CODING_WINDOWS['claude-sdk']);
    assert.equal(await codingContextWindow('codex', undefined, {}), KNOWN_CODING_WINDOWS.codex);
    assert.equal(KNOWN_CODING_WINDOWS.claude, 200_000);
  });
});

describe('F-128-T04 config codingContextWindows', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });
  const read = (extra: object) => {
    const home = mkdtempSync(join(tmpdir(), 'nerv-coding-window-'));
    dirs.push(home);
    writeFileSync(
      join(home, 'config.json'),
      JSON.stringify({
        port: 4317,
        language: 'en',
        timeZone: 'Europe/Rome',
        models: { local: { baseUrl: OLLAMA, model: 'm' } },
        base: { id: 'NERV-01', name: 'NERV-01' },
        ...extra,
      }),
    );
    return readConfig(home);
  };

  it('reads windows per agent and model', () => {
    const windows = { opencode: { 'qwen3-coder:30b': 65_536 }, claude: { default: 200_000 } };
    assert.deepEqual(read({ codingContextWindows: windows }).codingContextWindows, windows);
  });

  it('refuses an unknown agent, a window that is not a whole number from 1 to 10,000,000 and a list', () => {
    for (const bad of [
      { gpt: { default: 1000 } },
      { codex: { m: 0 } },
      { codex: { m: 1.5 } },
      { codex: { m: 1e300 } },
      { codex: { m: 10_000_001 } },
      { codex: [1] },
      [1],
    ])
      assert.throws(() => read({ codingContextWindows: bad }), /Invalid codingContextWindows/);
  });
});
