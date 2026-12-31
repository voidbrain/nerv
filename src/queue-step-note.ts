/** The note an agent leaves on a step of a queue's batch, checked before it is kept. Plain TypeScript. */
import { checkSkip } from './keeper-answer.ts';

/** Refuses a note that is too long or not one line, and a skip that does not say why (F-256-T74). */
export function checkStepNote(state: string, note: string | null): void {
  if (note !== null && (typeof note !== 'string' || note.length > 500))
    throw new Error('A note is up to 500 characters.');
  // F-185-T08: a newline would forge lines in the batch text other agents read back.
  if (note !== null && /[\u0000-\u001f\u007f]/.test(note))
    throw new Error('A note is one line, with no control characters.');
  if (state === 'skipped') checkSkip(note);
}
