/**
 * F-144-T03: load the local model with no prompt at known moments (service start, which includes the restart after an
 * update, and shortly before the daily brief), so the next reply does not wait for Ollama to load it. Every failure is
 * an outcome, never a throw: a warm-up never blocks a start or a brief. F-144-T06: never during an image run.
 */
export type WarmOutcome = 'warmed' | 'resident' | 'busy' | 'unreachable' | 'failed' | 'no-local-model' | 'image-run';

/** F-144-T06: ComfyUI's default loopback address, where Gauntlet's image runner (image-generation-v1) works. */
export const COMFY_URL = 'http://127.0.0.1:8188';

/**
 * F-144-T06: an image run is going on when ComfyUI answers with a job running or queued. Gauntlet's image runner
 * unloads Ollama's models (`--unload-ollama`, `keep_alive: 0`) or refuses while one is loaded, so loading one now would
 * take its memory. ComfyUI stopped, or an unreadable answer, is no image run.
 */
export async function comfyBusy(url = COMFY_URL): Promise<boolean> {
  try {
    const r = await fetch(`${url}/queue`, { signal: AbortSignal.timeout(1500) });
    const q = (await r.json()) as { queue_running?: unknown[]; queue_pending?: unknown[] };
    return r.ok && !!(q.queue_running?.length || q.queue_pending?.length);
  } catch {
    return false;
  }
}

/** F-144-T06: a warm-up held by an image run tries again each minute, at most 30 minutes; any other outcome ends it. */
export async function warmWhenFree(
  warm: () => Promise<WarmOutcome>,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((done) => setTimeout(done, ms).unref()),
): Promise<WarmOutcome> {
  let outcome = await warm();
  for (let i = 0; i < 30 && outcome === 'image-run'; i++) {
    await sleep(60_000);
    outcome = await warm();
  }
  return outcome;
}

/** Ollama's native API lives beside its OpenAI-compatible `/v1`. */
export function ollamaRoot(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, '').replace(/\/v1$/, '');
}

/**
 * Skipped while a live request holds or waits for the model, and when the model is already resident (`/api/ps`);
 * otherwise a prompt-less `POST /api/generate` with the configured `keep_alive` loads it.
 */
export async function warmModel(
  target: { baseUrl: string; model: string; keepAlive: string | -1 } | undefined,
  busy: (model: string) => boolean,
  loadTimeoutMs = 180_000,
  imageRun: () => Promise<boolean> = comfyBusy,
): Promise<WarmOutcome> {
  if (!target) return 'no-local-model';
  if (busy(target.model)) return 'busy';
  if (await imageRun()) return 'image-run';
  const root = ollamaRoot(target.baseUrl);
  let loaded: { models?: { name?: string; model?: string }[] };
  try {
    const ps = await fetch(`${root}/api/ps`, { signal: AbortSignal.timeout(3000) });
    if (!ps.ok) return 'failed';
    loaded = (await ps.json()) as typeof loaded;
  } catch (e) {
    return e instanceof SyntaxError ? 'failed' : 'unreachable';
  }
  if (loaded.models?.some((m) => m.name === target.model || m.model === target.model)) return 'resident';
  if (busy(target.model)) return 'busy';
  try {
    const reply = await fetch(`${root}/api/generate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: target.model, keep_alive: target.keepAlive }),
      signal: AbortSignal.timeout(loadTimeoutMs),
    });
    await reply.arrayBuffer();
    return reply.ok ? 'warmed' : 'failed';
  } catch {
    return 'failed';
  }
}
