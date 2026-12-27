import type { NoticeLevel } from './notice-levels.ts';
import { formatDate, type DateLanguage } from './dates.ts';
import { RpcFault } from './rpc.ts';
/**
 * F-135-T02: the watcher of the watcher (docs/design/main-base-watcher.md). On a base that is not the main one, the
 * Kaji heartbeat says each round whether the main base answered; after the silence limit this tells the owner once,
 * naming the base and when it was last heard, and once more when it answers again. A return inside the limit (a
 * planned update restart) sends nothing. F-249-T03 (owner 2026-12-23): also in quiet hours, as this says NERV is down. Plain TypeScript: the Kaji link feeds it, the inbox delivers what it says.
 */
/** Proposal A of F-135-T01 (owner question open; assumption until answered, cheap to change). */
export const MAIN_SILENCE_MS = 15 * 60_000;
export interface MainWatchOptions {
  limitMs: number;
  notify(message: string, level: NoticeLevel): Promise<void> | void;
  language?: () => DateLanguage;
  timeZone?: () => string | undefined;
}

const WORDS: Record<
  DateLanguage,
  {
    down: (main: string, since: string, minutes: string) => string;
    back: (main: string, minutes: string) => string;
  }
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
  /** The outage the owner was told about: which main, when it was last heard, and whether the warning timed out. */
  private told?: { main: string; since: string; late?: true };
  /**
   * B-436-T04: the main base answered again after `silentMs`, and that notice is not known to have arrived. Apart from
   * `told`: a late call may have delivered it, so a new silence is a new outage to tell.
   */
  private back?: { main: string; silentMs: number };
  private readonly options: MainWatchOptions;
  constructor(options: MainWatchOptions) {
    this.options = options;
  }
  /** One heartbeat round: `main` named as "Name (ID)", whether it answered, and when any base last heard it. */
  async beat(main: { id: string; label: string }, heard: boolean, lastHeard: string | undefined, now = new Date()) {
    const language = this.options.language?.() ?? 'en';
    if (this.told && this.told.main !== main.id) this.told = undefined;
    if (this.back && this.back.main !== main.id) this.back = undefined;
    if (heard) {
      if (this.told) this.back = { main: main.id, silentMs: now.getTime() - Date.parse(this.told.since) };
      this.told = undefined;
      const back = this.back;
      if (!back) return;
      this.back = undefined;
      try {
        await this.options.notify(WORDS[language].back(main.label, minutes(back.silentMs, language)), 'info');
      } catch (e) {
        // Refused or late: told again on the next round that hears it.
        this.back = back;
        throw e;
      }
      return;
    }
    if ((this.told && !this.told.late) || !lastHeard || now.getTime() - Date.parse(lastHeard) < this.options.limitMs)
      return;
    const previous = this.told;
    this.told = { main: main.id, since: lastHeard };
    try {
      await this.options.notify(
        WORDS[language].down(
          main.label,
          this.when(lastHeard, now, language),
          minutes(now.getTime() - Date.parse(lastHeard), language),
        ),
        'urgent',
      );
    } catch (e) {
      // Timed out (-32001): may have arrived; other errors mean refused (keep an earlier late warning).
      const late = e instanceof RpcFault && e.code === -32001;
      this.told = late ? { main: main.id, since: lastHeard, late: true } : previous;
      throw e;
    }
    // The new outage replaces the end of the one before it.
    this.back = undefined;
  }
  /** A time, with the day when it is not today. */
  private when(at: string, now: Date, language: DateLanguage) {
    const timeZone = this.options.timeZone?.();
    const d = formatDate(at, language, { now, timeZone });
    return formatDate(now.toISOString(), language, { now, timeZone }).short === d.short
      ? d.time
      : `${d.short} ${d.time}`;
  }
}
