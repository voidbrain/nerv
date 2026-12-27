import type { ChatStop } from './chat-options.ts';
import type { StoreApi } from './runtime-api.ts';

/** A panel's question to Misato: the last one of each panel is kept. */
export class PanelQuestion {
  readonly question: string;
  at = Date.now();
  /** Undefined while Misato is at it; null when she could not answer. */
  answer?: string | null;
  /** The start of its sortie's id: a panel gets it only with the answer. */
  sortie?: string;
  /** F-011-T18: the whole id, for this panel's own stop; it never leaves. */
  private running?: string;
  private readonly stopping = new AbortController();
  readonly stop: ChatStop = { signal: this.stopping.signal, opened: (id) => (this.running = id) };

  constructor(question: string) {
    this.question = question;
  }

  get open(): boolean {
    return this.answer === undefined && !this.stopping.signal.aborted;
  }

  /** The spear first: when it fails, the question goes on. What already ran is not undone. */
  async takeBack(spear: NonNullable<StoreApi['spear']>, source: string): Promise<void> {
    if (this.running) await spear(this.running, `The owner took the question back (${source}).`);
    this.stopping.abort();
  }
}
