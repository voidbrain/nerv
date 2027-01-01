// A queue that may freeze no next batch because another queue's batch cannot be read: the words for it (English and
// Italian), and the owner's two messages, one after an hour and one when it is over (F-185-T70).
import { queueName } from './queue-runs.ts';

const HOUR_MS = 60 * 60_000;

const WORDS = {
  en: {
    why: (cause: string) => `no next batch: ${cause}'s batch cannot be read, so no step is known to be free`,
    hour: (queue: string, cause: string) =>
      `${queue} has had no next batch for an hour: the batch of ${cause} cannot be read. NERV tries again; ${cause} needs a look.`,
    over: (queue: string, cause: string) => `The batch of ${cause} can be read again: ${queue} freezes its next batch.`,
  },
  it: {
    why: (cause: string) =>
      `nessun prossimo lotto: il lotto di ${cause} non si legge, quindi non si sa quale passo sia libero`,
    hour: (queue: string, cause: string) =>
      `${queue} è senza prossimo lotto da un'ora: il lotto di ${cause} non si legge. NERV riprova; ${cause} va guardata.`,
    over: (queue: string, cause: string) =>
      `Il lotto di ${cause} si legge di nuovo: ${queue} congela il suo prossimo lotto.`,
  },
};

type Tongue = keyof typeof WORDS;
type Say = (message: string, level: 'important' | 'info', undo: () => void) => void;

/** What a queue that waits for another queue's unreadable batch says as its wait, in the list and on the River. */
export const unreadWhy = (language: Tongue, cause: number): string => WORDS[language].why(queueName(cause));

export class UnreadHolds {
  private readonly held = new Map<number, { cause: number; since: number; said: boolean }>();

  /** The queue's freeze failed on `cause`'s batch: the hour counts from the first failure. */
  start(queue: number, cause: number, now: Date): void {
    if (this.held.get(queue)?.cause !== cause) this.held.set(queue, { cause, since: now.getTime(), said: false });
  }

  /** `waitingOn(queue)`: the queue whose batch this one still waits for, if any. */
  pass(now: Date, waitingOn: (queue: number) => number | undefined, language: Tongue, say: Say): void {
    const w = WORDS[language];
    for (const [queue, h] of this.held) {
      const [q, cause] = [queueName(queue), queueName(h.cause)];
      if (waitingOn(queue) !== h.cause) {
        this.held.delete(queue);
        if (h.said) say(w.over(q, cause), 'info', () => void this.held.set(queue, h));
      } else if (!h.said && now.getTime() - h.since >= HOUR_MS) {
        h.said = true;
        say(w.hour(q, cause), 'important', () => void (h.said = false));
      }
    }
  }
}
