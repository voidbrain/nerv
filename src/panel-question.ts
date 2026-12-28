import type { ChatStop } from './chat-options.ts';
import type { MisatoRoute } from './misato-routes.ts';
import type { StoreApi } from './runtime-api.ts';

export const QUESTION = 200;

/** What a panel asks, and by which route when it names one; undefined when it is no question. */
export function panelQuestion(b: Record<string, unknown>): { question: string; route?: string } | undefined {
  const { question, route } = b;
  if (
    Object.keys(b).some((k) => k !== 'question' && k !== 'route') ||
    typeof question !== 'string' ||
    !question.trim() ||
    question.length > QUESTION ||
    question.trim().startsWith('/')
  )
    return undefined;
  if (route === undefined) return { question };
  return typeof route === 'string' ? { question, route } : undefined;
}

/** A panel's question to Misato: the last one of each panel is kept. */
export class PanelQuestion {
  readonly question: string;
  at = Date.now();
  /** Undefined while Misato is at it; null when she could not answer. */
  answer?: string | null;
  /** The start of its sortie's id: a panel gets it only with the answer. */
  sortie?: string;
  /** F-011-T20: the route of the model that gave the answer; none when NERV wrote it or there is no answer. */
  by?: MisatoRoute;
  /** F-011-T18: the whole id, for this panel's own stop; it never leaves. */
  private running?: string;
  private readonly stopping = new AbortController();
  readonly stop: ChatStop = {
    signal: this.stopping.signal,
    opened: (id) => (this.running = id),
    answered: (route) => (this.by = route),
    byNerv: () => delete this.by,
  };

  constructor(question: string, route?: MisatoRoute) {
    this.question = question;
    if (route) this.stop.route = route;
  }

  get open(): boolean {
    return this.answer === undefined && !this.stopping.signal.aborted;
  }

  /**
   * The spear first: when it fails, the question goes on. What already ran is not undone. A request can go on in another
   * sortie while its first is stopped: then that one is stopped too.
   */
  async takeBack(spear: NonNullable<StoreApi['spear']>, source: string): Promise<void> {
    for (let last: string | undefined; this.running && this.running !== last;) {
      last = this.running;
      await spear(last, `The owner took the question back (${source}).`);
    }
    this.stopping.abort();
  }
}
