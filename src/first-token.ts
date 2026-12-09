/**
 * F-144-T05: time to first token of each local model call, split by whether the model was already loaded (cold or
 * warm), so doctor shows what keeping the model warm gains. In memory only, bounded per model, never any prompt text.
 */
export const FIRST_TOKEN_SAMPLES = 50;

export interface FirstTokenMedian {
  medianMs: number | null;
  samples: number;
}

export class FirstTokenSeries {
  private readonly series = new Map<string, { cold: number[]; warm: number[] }>();

  record(model: string, warm: boolean, ms: number): void {
    const entry = this.series.get(model) ?? { cold: [], warm: [] };
    const list = warm ? entry.warm : entry.cold;
    list.push(Math.round(ms));
    if (list.length > FIRST_TOKEN_SAMPLES) list.shift();
    this.series.set(model, entry);
  }

  /** Per model, the median time to first token cold and warm with their sample counts; "no data yet" when empty. */
  summary(): Record<string, { cold: FirstTokenMedian; warm: FirstTokenMedian }> | 'no data yet' {
    if (!this.series.size) return 'no data yet';
    const median = (list: number[]): FirstTokenMedian => {
      const sorted = [...list].sort((a, b) => a - b);
      const mid = Math.floor(sorted.length / 2);
      return {
        medianMs: sorted.length
          ? sorted.length % 2
            ? sorted[mid]!
            : Math.round((sorted[mid - 1]! + sorted[mid]!) / 2)
          : null,
        samples: sorted.length,
      };
    };
    return Object.fromEntries(
      [...this.series].map(([model, { cold, warm }]) => [model, { cold: median(cold), warm: median(warm) }]),
    );
  }
}

/**
 * Whether the model should still be loaded when a call starts: this brain used it within its keep-alive, or it is kept
 * always. Undefined before this brain's first call on it, when that cannot be told (the call is then not counted).
 * Asking Ollama's `/api/ps` before every call would add a request to each reply.
 */
export function wasLoaded(lastUseMs: number | undefined, keepAlive: string | -1, nowMs: number): boolean | undefined {
  if (lastUseMs === undefined) return undefined;
  if (keepAlive === -1) return true;
  const m = /^(\d+)(s|m|h)$/.exec(keepAlive);
  return !!m && nowMs - lastUseMs < Number(m[1]) * { s: 1000, m: 60_000, h: 3_600_000 }[m[2] as 's' | 'm' | 'h'];
}
