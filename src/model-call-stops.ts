import type { ModelCall } from './rpc.ts';

/** F-011-T18: the model calls that a sortie waits for now, so that stopping the sortie ends them. */
export class ModelCallStops {
  private readonly calls = new Map<string, Set<AbortController>>();

  /** Runs `call`, which `stop` with this sortie can end. A caller that follows its own call keeps doing that itself. */
  async run<T>(sortieId: unknown, model: ModelCall | undefined, call: (model?: ModelCall) => Promise<T>): Promise<T> {
    if (model || typeof sortieId !== 'string') return call(model);
    const stop = new AbortController();
    const calls = this.calls.get(sortieId) ?? new Set();
    this.calls.set(sortieId, calls.add(stop));
    try {
      return await call({ signal: stop.signal, began: () => {} });
    } finally {
      calls.delete(stop);
      if (!calls.size) this.calls.delete(sortieId);
    }
  }

  stop(sortieId: string): void {
    for (const call of this.calls.get(sortieId) ?? []) call.abort();
  }
}
