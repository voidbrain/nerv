/** B-436-T06: a poll that skips its turn while its last one is still open, so one answer is acted on once. */
export function oneAtATime(run: () => Promise<void>): () => Promise<void> {
  let open = false;
  return async () => {
    if (open) return;
    open = true;
    try {
      await run();
    } finally {
      open = false;
    }
  };
}
