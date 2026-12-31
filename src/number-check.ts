/**
 * F-256-T68: once a day NERV compares a number it shows with its source, read again in another way. A difference is a
 * finding with both values; a source that does not answer is said, never taken as equal. Plain code, no framework.
 */
export interface NumberCheck {
  name: string;
  /** The number as it is shown. */
  shown: () => number | Promise<number>;
  /** The same number read again from its source in another way; null when the source has no answer. */
  source: () => number | null | Promise<number | null>;
}

export type NumberFinding =
  { name: string; kind: 'differs'; shown: number; source: number } | { name: string; kind: 'no-source'; why: string };

export const NUMBER_CHECK_EVERY_MS = 24 * 3_600_000;

export async function checkNumbers(checks: NumberCheck[]): Promise<NumberFinding[]> {
  const found: NumberFinding[] = [];
  for (const c of checks) {
    let source: number | null;
    try {
      source = await c.source();
    } catch (e) {
      found.push({ name: c.name, kind: 'no-source', why: e instanceof Error ? e.message : String(e) });
      continue;
    }
    if (source === null || Number.isNaN(source)) {
      found.push({ name: c.name, kind: 'no-source', why: 'the source gave no number' });
      continue;
    }
    const shown = await c.shown();
    if (shown !== source) found.push({ name: c.name, kind: 'differs', shown, source });
  }
  return found;
}

export function sayFinding(f: NumberFinding): string {
  return f.kind === 'differs'
    ? `The number "${f.name}" shows ${f.shown}, its source says ${f.source}.`
    : `The number "${f.name}" could not be checked: ${f.why}.`;
}

/** Runs the check at the start and then every day (or `everyMs`); each finding goes to `say`. Returns its end. */
export function startNumberCheck(
  checks: () => NumberCheck[],
  say: (line: string) => void,
  everyMs = NUMBER_CHECK_EVERY_MS,
): () => void {
  const run = () =>
    void checkNumbers(checks())
      .then((found) => found.forEach((f) => say(sayFinding(f))))
      .catch((e) => console.error(`The numbers could not be checked: ${e instanceof Error ? e.message : String(e)}`));
  run();
  const timer = setInterval(run, everyMs);
  timer.unref();
  return () => clearInterval(timer);
}
