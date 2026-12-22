import type { NoticeLevel } from './notice-levels.ts';
import { localClock } from './brief.ts';
import { formatDate, type DateLanguage } from './dates.ts';
/**
 * F-135-T02: the watcher of the watcher (docs/design/main-base-watcher.md). On a base that is not the main one, the
 * Kaji heartbeat says each round whether the main base answered; after the silence limit this tells the owner once,
 * naming the base and when it was last heard, and once more when it answers again. A return inside the limit (a
 * planned update restart) sends nothing. Plain TypeScript: the Kaji link feeds it, the inbox delivers what it says.
 */
/** Proposal A of F-135-T01 (owner question open; assumption until answered, cheap to change). */
export const MAIN_SILENCE_MS = 15 * 60_000;
/**
 * F-135-T06 (owner 2026-12-09, "wait for a 07:00 summary"): night is 23:00 to 07:00 local, the quiet window of the
 * F-135-T01 design note. At night the notices wait; the first round from 07:00 sends what happened.
 */
export function mainWatchQuiet(now: Date, timeZone: string): boolean {
  const { minutes } = localClock(now, timeZone);
  return minutes >= 23 * 60 || minutes < 7 * 60;
}

export interface MainWatchOptions {
  limitMs: number;
  notify(message: string, level: NoticeLevel): Promise<void> | void;
  language?: () => DateLanguage;
  timeZone?: () => string | undefined;
  /** At night (`mainWatchQuiet`) the notices wait for the first round after it. */
  quiet?: (now: Date) => boolean;
}

const WORDS: Record<
  DateLanguage,
  {
    down: (main: string, since: string, minutes: string) => string;
    back: (main: string, minutes: string) => string;
    night: (main: string, from: string, to: string, minutes: string) => string;
  }
> = {
  en: {
    down: (main, since, minutes) =>
      `⚠️ The main base ${main} has not answered since ${since} (${minutes}). What it sends, reminders and cards, waits until it is back, and Grover and FPVBuddy alerts are not being delivered while it is silent. You will hear here when it answers again.`,
    back: (main, minutes) => `✅ The main base ${main} answers again, after ${minutes} of silence.`,
    night: (main, from, to, minutes) =>
      `🌙 During the night the main base ${main} did not answer from ${from} to ${to} (${minutes}); it answers again.`,
  },
  it: {
    down: (main, since, minutes) =>
      `⚠️ La base principale ${main} non risponde dalle ${since} (${minutes}). Quello che invia, promemoria e schede, aspetta finché non torna. Gli avvisi di Grover e FPVBuddy non vengono consegnati finché tace. Qui saprai quando risponde di nuovo.`,
    back: (main, minutes) => `✅ La base principale ${main} risponde di nuovo, dopo ${minutes} di silenzio.`,
    night: (main, from, to, minutes) =>
      `🌙 Stanotte la base principale ${main} non ha risposto dalle ${from} alle ${to} (${minutes}); ora risponde di nuovo.`,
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
  /** F-135-T06: silences seen at night, not told yet; `back` once the main answered again. */
  private held: { main: string; label: string; since: string; back?: string }[] = [];
  private readonly options: MainWatchOptions;
  constructor(options: MainWatchOptions) {
    this.options = options;
  }
  /** One heartbeat round: `main` named as "Name (ID)", whether it answered, and when any base last heard it. */
  async beat(main: { id: string; label: string }, heard: boolean, lastHeard: string | undefined, now = new Date()) {
    const language = this.options.language?.() ?? 'en';
    if (this.told && this.told.main !== main.id) this.told = undefined;
    if (this.options.quiet?.(now)) return this.hold(main, heard, lastHeard, now);
    if (this.held.length) await this.summary(heard, now, language);
    if (heard) {
      if (!this.told) return;
      const since = this.told.since;
      this.told = undefined;
      await this.options.notify(
        WORDS[language].back(main.label, minutes(now.getTime() - Date.parse(since), language)),
        'info',
      );
      return;
    }
    if (this.told || !lastHeard || now.getTime() - Date.parse(lastHeard) < this.options.limitMs) return;
    this.told = { main: main.id, since: lastHeard };
    try {
      await this.options.notify(
        WORDS[language].down(
          main.label,
          this.when(lastHeard, now, language),
          minutes(now.getTime() - Date.parse(lastHeard), language),
        ),
        'important',
      );
    } catch (e) {
      // Not delivered: told again on the next round.
      this.told = undefined;
      throw e;
    }
  }
  /** At night: note a silence past the limit, or a return, for the 07:00 summary; tell nothing. */
  private hold(main: { id: string; label: string }, heard: boolean, lastHeard: string | undefined, now: Date) {
    const open = this.held.find((h) => !h.back);
    if (heard) {
      if (this.told)
        this.held.push({ main: main.id, label: main.label, since: this.told.since, back: now.toISOString() });
      else if (open) open.back = now.toISOString();
      this.told = undefined;
      return;
    }
    if (this.told || open || !lastHeard || now.getTime() - Date.parse(lastHeard) < this.options.limitMs) return;
    this.held.push({ main: main.id, label: main.label, since: lastHeard });
  }
  /** The first round after the night: one message for the silences that ended; one still going gets the usual notice. */
  private async summary(heard: boolean, now: Date, language: DateLanguage) {
    const held = this.held;
    this.held = [];
    const open = held.find((h) => !h.back);
    if (open && heard) open.back = now.toISOString();
    const done = held.filter((h) => h.back);
    if (!done.length) return;
    try {
      await this.options.notify(
        done
          .map((h) =>
            WORDS[language].night(
              h.label,
              this.when(h.since, now, language),
              this.when(h.back!, now, language),
              minutes(Date.parse(h.back!) - Date.parse(h.since), language),
            ),
          )
          .join('\n'),
        'info',
      );
    } catch (e) {
      // Not delivered: summarised again on the next round.
      this.held = held;
      throw e;
    }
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
