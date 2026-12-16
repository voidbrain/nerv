import { formatDate, type DateLanguage } from './dates.ts';
/**
 * F-135-T02: the watcher of the watcher (docs/design/main-base-watcher.md). On a base that is not the main one, the
 * Kaji heartbeat says each round whether the main base answered; after the silence limit this tells the owner once,
 * naming the base and when it was last heard, and once more when it answers again. A return inside the limit (a
 * planned update restart) sends nothing. Plain TypeScript: the Kaji link feeds it, the inbox delivers what it says.
 */
/** Proposal A of F-135-T01 (owner question open; assumption until answered, cheap to change). */
export const MAIN_SILENCE_MS = 15 * 60_000;

export interface MainWatchOptions {
  limitMs: number;
  notify(message: string): Promise<void> | void;
  language?: () => DateLanguage;
  timeZone?: () => string | undefined;
}

const WORDS: Record<
  DateLanguage,
  { down: (main: string, since: string, minutes: string) => string; back: (main: string, minutes: string) => string }
> = {
  en: {
    down: (main, since, minutes) =>
      `⚠️ The main base ${main} has not answered since ${since} (${minutes}). What it sends, reminders and cards, waits until it is back, and Grover and FPVBuddy alerts are not being delivered while it is silent. You will hear here when it answers again.`,
    back: (main, minutes) => `✅ The main base ${main} answers again, after ${minutes} of silence.`,
  },
  it: {
    down: (main, since, minutes) =>
      `⚠️ La base principale ${main} non risponde dalle ${since} (${minutes}). Quello che invia, promemoria e schede, aspetta finché non torna. Gli avvisi di Grover e FPVBuddy non vengono consegnati finché tace. Qui saprai quando risponde di nuovo.`,
    back: (main, minutes) => `✅ La base principale ${main} risponde di nuovo, dopo ${minutes} di silenzio.`,
  },
};
const minutes = (ms: number, language: DateLanguage) => {
  const n = Math.max(1, Math.round(ms / 60_000));
  if (language === 'it') return `${n} ${n === 1 ? 'minuto' : 'minuti'}`;
  return `${n} ${n === 1 ? 'minute' : 'minutes'}`;
};

export class MainWatcher {
  /** The outage the owner was told about: which main, and when it was last heard. */
  private told?: { main: string; since: string };
  private readonly options: MainWatchOptions;
  constructor(options: MainWatchOptions) {
    this.options = options;
  }
  /** One heartbeat round: `main` named as "Name (ID)", whether it answered, and when any base last heard it. */
  async beat(main: { id: string; label: string }, heard: boolean, lastHeard: string | undefined, now = new Date()) {
    const language = this.options.language?.() ?? 'en';
    if (this.told && this.told.main !== main.id) this.told = undefined;
    if (heard) {
      if (!this.told) return;
      const since = this.told.since;
      this.told = undefined;
      await this.options.notify(WORDS[language].back(main.label, minutes(now.getTime() - Date.parse(since), language)));
      return;
    }
    if (this.told || !lastHeard || now.getTime() - Date.parse(lastHeard) < this.options.limitMs) return;
    this.told = { main: main.id, since: lastHeard };
    const timeZone = this.options.timeZone?.();
    const at = formatDate(lastHeard, language, { now, timeZone });
    const today = formatDate(now.toISOString(), language, { now, timeZone }).short === at.short;
    try {
      await this.options.notify(
        WORDS[language].down(
          main.label,
          today ? at.time : `${at.short} ${at.time}`,
          minutes(now.getTime() - Date.parse(lastHeard), language),
        ),
      );
    } catch (e) {
      // Not delivered: told again on the next round.
      this.told = undefined;
      throw e;
    }
  }
}
