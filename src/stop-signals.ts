/** `npm start` passes on the Ctrl-C that the terminal has sent already: one press arrives twice. */
const SAME_PRESS_MS = 1000;

/** The handler of a stop signal: `first` once, `again` for a signal that comes more than a second later. */
export function onStopSignal(first: () => void, again: () => void): () => void {
  let since: number | undefined;
  return () => {
    if (since === undefined) {
      first();
      since = performance.now();
    } else if (performance.now() - since >= SAME_PRESS_MS) again();
  };
}
