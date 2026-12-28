import { databasePath, readConfig } from './config.ts';
import { coordinatorChannelAuthority } from './coordinator-serve.ts';
import { readBasePrinter } from './printer-lan.ts';
import { askRemotePrinter, type PrinterReading } from './printer-status.ts';
import { readPrintRecord, writePrintRecord, type WatchedPrint } from './printer-record.ts';
import { printFailed } from './printer-watch.ts';

/**
 * F-087-T07: watches the A1 over the local network and tells the owner once when a print ends or fails. Read only: it
 * only asks for the printer's own report (`readPrinter`) and never starts, pauses or stops a print. A print is told when
 * it was seen running and then reads FINISH or FAILED, also when NERV restarted between (the print seen is kept in the
 * home, then told without a time); a print never seen running is not told. The time is the watch's own, so it is said only for a print seen from its start, and as
 * "about": the printer is asked every few minutes. Only the active main base looks, so an end is told once.
 */
const MINUTE = 60_000;
const ACTIVE = new Set(['PREPARE', 'SLICING', 'RUNNING', 'PAUSE']);
/** A print seen at or before this share is seen from its start. */
const FROM_START = 5;
/** The A1 may be asked for a full report every few minutes at most (docs/decisions/bambu-print-handoff.md). */
const EVERY = 5 * MINUTE;

/** This base's printer, else the slicing base's (as printer.status, src/executors.ts): what the panel and the watch read. */
export function printerReader(
  home: string,
  settings: () => { prints?: { printer?: unknown; slicer?: string } },
  base: string,
  kaji: () => { askPrinter(peerId: string): Promise<unknown> } | undefined,
): () => Promise<PrinterReading> {
  return async () => {
    const { printer, slicer } = settings().prints ?? {};
    if (printer || !slicer || slicer === base) return readBasePrinter(home);
    return askRemotePrinter(slicer, () => kaji()?.askPrinter(slicer) ?? Promise.reject(new Error('No Kaji line.')));
  };
}

/** The parts of the service the watch needs. */
interface PrintEndRuntime {
  notice(text: string, options: { level: 'important' }): Promise<void>;
  mainBase(): Promise<{ self: boolean; online: boolean } | undefined>;
}

/** Starts the watch of the service; its end is an important notice (Telegram per F-249's levels). Returns its stop. */
export function watchPrintEnds(
  runtime: PrintEndRuntime,
  home: string,
  baseId: string,
  read: () => Promise<PrinterReading>,
): () => void {
  const watch = new PrintEndWatch({
    ...recordedHost(home),
    read,
    notify: (text) => void runtime.notice(text, { level: 'important' }).catch(() => {}),
    language: () => (readConfig(home).language === 'it' ? 'it' : 'en'),
    // As the stall notices (Runtime.checkStalls): the coordinator lease, and quiet beside another main base online.
    tells: async () => {
      const root = readConfig(home).kaji?.root;
      const authority = coordinatorChannelAuthority({ home, databasePath: databasePath(home), baseId, root });
      try {
        if (!authority()) return false;
      } finally {
        authority.close();
      }
      const main = await runtime.mainBase();
      return !main || main.self || !main.online;
    },
  });
  watch.start();
  return () => watch.stop();
}

/** The watch's memory in this base's home: what it saw running (kept across a restart) and the print NERV started. */
function recordedHost(home: string): Pick<PrintEndHost, 'restore' | 'remember' | 'started'> {
  return {
    restore: () => readPrintRecord(home).seen,
    remember: (seen) => {
      try {
        writePrintRecord(home, { seen });
      } catch {
        // The memory only serves a restart.
      }
    },
    started: () => readPrintRecord(home).started,
  };
}

export type PrintEnd = 'finished' | 'failed' | 'stopped';

export interface PrintEndNotice {
  end: PrintEnd;
  /** Minutes the print took, and the minutes the printer estimated when it started; both only for a print seen from its start. */
  tookMin?: number;
  estimateMin?: number;
  /** Grams the slice said, for a print NERV started. */
  grams?: number;
}

export function printEndText(n: PrintEndNotice, language: 'it' | 'en'): string {
  const grams =
    n.grams === undefined
      ? ''
      : language === 'it'
        ? ` Stima del file: ${n.grams} g.`
        : ` Slice estimate: ${n.grams} g.`;
  const times =
    n.tookMin === undefined
      ? ''
      : language === 'it'
        ? ` Durata circa ${n.tookMin} min${n.estimateMin === undefined ? '' : `, stimati ${n.estimateMin}`}.`
        : ` Took about ${n.tookMin} min${n.estimateMin === undefined ? '' : `, estimated ${n.estimateMin}`}.`;
  const head =
    language === 'it'
      ? { finished: 'La stampa è finita.', failed: 'La stampa è fallita.', stopped: 'La stampa è stata fermata.' }
      : { finished: 'The print is finished.', failed: 'The print failed.', stopped: 'The print was stopped.' };
  return `${head[n.end]}${times}${grams}`;
}

export interface PrintEndHost {
  read(): Promise<PrinterReading>;
  /** Hands the owner's notice to the inbox, as an important one. */
  notify(text: string): void;
  language(): 'it' | 'en';
  /** Whether this base is the one that looks and tells; not asked for: it is. */
  tells?(): Promise<boolean>;
  now?(): number;
  /** The print seen running before a restart, if the host kept it. */
  restore?(): WatchedPrint | undefined;
  /** Keeps the print being watched (or none), for a restart. */
  remember?(seen: WatchedPrint | undefined): void;
  /** The print NERV started last: when, and the grams its slice said. */
  started?(): { at: number; grams?: number } | undefined;
}

/** A print NERV started at about the time the watch saw one begin is that print. */
const SAME_START = 10 * MINUTE;

export class PrintEndWatch {
  private readonly host: PrintEndHost;
  private seen: WatchedPrint | undefined;
  /** A print restored after a restart, not yet seen running again: if it ended meanwhile, its time is not known. */
  private restored = false;
  private busy = false;
  private next = 0;
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(host: PrintEndHost) {
    this.host = host;
    this.seen = host.restore?.();
    this.restored = this.seen !== undefined;
  }

  /** One look, when it is due. A print that is not read (the printer is off or does not answer) is looked for again. */
  async tick(): Promise<void> {
    const now = this.host.now?.() ?? Date.now();
    if (this.busy || now < this.next) return;
    this.busy = true;
    this.next = now + EVERY;
    try {
      if (this.host.tells && !(await this.host.tells().catch(() => false))) return;
      const reading = await this.host.read().catch((): PrinterReading => ({ state: 'UNREADABLE' }));
      this.look(reading, now);
    } finally {
      this.busy = false;
    }
  }

  private look(reading: PrinterReading, now: number): void {
    const { state, percent, minutesLeft } = reading;
    if (ACTIVE.has(state)) {
      this.restored = false;
      // A share lower than before is another print, begun between two looks.
      if (!this.seen || (percent !== undefined && percent < this.seen.percent)) {
        const estimateMin =
          percent !== undefined && percent <= FROM_START && minutesLeft !== undefined
            ? Math.round(minutesLeft / (1 - percent / 100))
            : undefined;
        const at = estimateMin === undefined ? now : now - (estimateMin - minutesLeft!) * MINUTE;
        const started = estimateMin === undefined ? undefined : this.host.started?.();
        const grams =
          started?.grams !== undefined && Math.abs(started.at - at) <= SAME_START ? started.grams : undefined;
        this.seen = {
          at,
          percent: percent ?? 0,
          ...(estimateMin === undefined ? {} : { estimateMin }),
          ...(grams === undefined ? {} : { grams }),
        };
      } else if (percent !== undefined) this.seen.percent = percent;
      this.host.remember?.(this.seen);
      return;
    }
    // A printer that does not answer, or says nothing of its state, leaves the print as it was seen.
    if (state !== 'FINISH' && state !== 'FAILED' && state !== 'IDLE') return;
    const seen = this.seen;
    this.seen = undefined;
    this.host.remember?.(undefined);
    if (!seen || state === 'IDLE') return;
    const end: PrintEnd = state === 'FINISH' ? 'finished' : printFailed(reading) ? 'failed' : 'stopped';
    // A print that ended while NERV was off has no time of its own: it was found ended, not seen to end.
    const times = seen.estimateMin !== undefined && !this.restored;
    this.restored = false;
    this.host.notify(
      printEndText(
        {
          end,
          ...(times ? { tookMin: Math.round((now - seen.at) / MINUTE), estimateMin: seen.estimateMin } : {}),
          ...(seen.grams === undefined ? {} : { grams: seen.grams }),
        },
        this.host.language(),
      ),
    );
  }

  start(everyMs = 30_000): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), everyMs);
    this.timer.unref?.();
    void this.tick();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }
}
