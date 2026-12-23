import { formatDurationMs } from './timing.ts';

/**
 * F-267: what `nerv update` prints while it works. In a terminal the running step has a moving sign and its time so
 * far, and stays as one line once it ends. Anywhere else (a log, `--background`, launchd, TERM=dumb) each step is a
 * plain line when it starts and one when it ends. NO_COLOR leaves out the colours.
 */
export interface UpdateProgress {
  /** A step begins, with a hint on its own line above it; the one before it, if still open, is done. The same step again changes nothing. */
  step(text: string, hint?: string): void;
  /** The running step, if one is open, has ended; also called once at the end of the update. */
  done(ok: boolean): void;
}
export interface ProgressOutput {
  isTTY?: boolean;
  columns?: number;
  write(text: string): unknown;
  on?(event: 'error', listener: () => void): unknown;
}

const WORDS = { en: { done: 'done', failed: 'failed' }, it: { done: 'fatto', failed: 'non riuscito' } } as const;
const SIGNS = [...'⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏'];
const FRAME_MS = 100;
const GREEN = 32;
const RED = 31;

export function updateProgress(
  out: ProgressOutput,
  env: NodeJS.ProcessEnv,
  language: 'en' | 'it' = 'en',
): UpdateProgress {
  // The reader may leave (`nerv update | head -1`): display only, so it never stops an update half-way.
  out.on?.('error', () => {});
  const live = out.isTTY === true && env.TERM !== 'dumb';
  const paint = (sign: string, colour: number) => (env.NO_COLOR ? sign : `\x1b[${colour}m${sign}\x1b[0m`);
  let open: { text: string; at: number; timer?: NodeJS.Timeout } | undefined;
  const time = () => formatDurationMs(performance.now() - open!.at);
  let frame = 0;
  const draw = () => {
    // One terminal line at most: a wrapped line could not be rewritten in place.
    const room = (out.columns || 80) - time().length - 4;
    const text = open!.text.length > room ? `${open!.text.slice(0, Math.max(0, room - 1))}…` : open!.text;
    out.write(`\r\x1b[2K${SIGNS[frame++ % SIGNS.length]} ${text} ${time()}`);
  };
  const done = (ok: boolean) => {
    if (!open) return;
    clearInterval(open.timer);
    if (live) out.write(`\r\x1b[2K${ok ? paint('✓', GREEN) : paint('✗', RED)} ${open.text} ${time()}\n`);
    else out.write(`${open.text}: ${ok ? WORDS[language].done : WORDS[language].failed}, ${time()}\n`);
    open = undefined;
  };
  return {
    step(text, hint) {
      if (open?.text === text) return;
      done(true);
      if (hint) out.write(`${hint}\n`);
      open = { text, at: performance.now() };
      if (!live) return void out.write(`${text}…\n`);
      draw();
      open.timer = setInterval(draw, FRAME_MS).unref();
    },
    done,
  };
}
