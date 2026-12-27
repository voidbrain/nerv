import type { ModelCall } from './rpc.ts';

/** F-011-T18: the model calls that a sortie waits for now, so that stopping the sortie ends them. */
export class ModelCallStops {
  private readonly stopped: (sortieId: string) => Promise<boolean>;
  private readonly everyMs: number;
  private readonly calls = new Map<string, Set<AbortController>>();

  /** `stopped` is asked every `everyMs` while a call runs: the command line stops a sortie from its own process. */
  constructor(stopped: (sortieId: string) => Promise<boolean>, everyMs = 2000) {
    this.stopped = stopped;
    this.everyMs = everyMs;
  }

  /** Runs `call`, which `stop` with this sortie can end. A caller that follows its own call keeps doing that itself. */
  async run<T>(sortieId: unknown, model: ModelCall | undefined, call: (model?: ModelCall) => Promise<T>): Promise<T> {
    if (model || typeof sortieId !== 'string') return call(model);
    const stop = new AbortController();
    const calls = this.calls.get(sortieId) ?? new Set();
    this.calls.set(sortieId, calls.add(stop));
    const look = setInterval(() => {
      void this.stopped(sortieId).then(
        (yes) => yes && stop.abort(),
        () => {},
      );
    }, this.everyMs);
    look.unref();
    try {
      return await call({ signal: stop.signal, began: () => {} });
    } finally {
      clearInterval(look);
      calls.delete(stop);
      if (!calls.size) this.calls.delete(sortieId);
    }
  }

  stop(sortieId: string): void {
    for (const call of this.calls.get(sortieId) ?? []) call.abort();
  }
}
