/**
 * B-436-T04: a call the nervous process refused ("Process queue is full.", -32004) or answered late (-32001) is retried
 * on the caller's next pass; its log line is written at most once a minute per call kind, saying how many more came
 * since. Any other failure is logged as before, every time.
 */
const EVERY_MS = 60_000;

export function isQueueRefusal(e: unknown): boolean {
  const code = (e as { code?: unknown } | null)?.code;
  if (code === -32004 || code === -32001) return true;
  const message = e instanceof Error ? e.message : '';
  return /Process queue is full|timed out after \d+ ms; outcome may be unknown/.test(message);
}

export function refusalLog(
  log: (line: string) => void,
  now: () => number = Date.now,
): (kind: string, e: unknown, fallback: string) => void {
  const last = new Map<string, { atMs: number; quiet: number }>();
  return (kind, e, fallback) => {
    const reason = e instanceof Error ? e.message : fallback;
    if (!isQueueRefusal(e)) return log(`${kind}: ${reason}.`);
    const at = now();
    const seen = last.get(kind);
    if (seen && at - seen.atMs < EVERY_MS) {
      seen.quiet++;
      return;
    }
    const more = seen?.quiet ? ` (${seen.quiet} more since the last warning)` : '';
    log(`${kind}: ${reason}; retried on the next pass${more}.`);
    last.set(kind, { atMs: at, quiet: 0 });
  };
}
