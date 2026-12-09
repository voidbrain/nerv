/**
 * F-144-T03: load the local model with no prompt at known moments (service start, which includes the restart after an
 * update, and shortly before the daily brief), so the next reply does not wait for Ollama to load it. Every failure is
 * an outcome, never a throw: a warm-up never blocks a start or a brief.
 */
export type WarmOutcome = 'warmed' | 'resident' | 'busy' | 'unreachable' | 'failed' | 'no-local-model';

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
): Promise<WarmOutcome> {
  if (!target) return 'no-local-model';
  if (busy(target.model)) return 'busy';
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
