import { readBasePrinter } from './printer-lan.ts';
import { askRemotePrinter, type PrinterReading } from './printer-status.ts';
import { printFailed } from './printer-watch.ts';

/**
 * F-087-T07: watches the A1 over the local network and tells the owner once when a print ends or fails. Read only: it
 * only asks for the printer's own report (`readPrinter`) and never starts, pauses or stops a print. A print is told when
 * it was seen running and then reads FINISH or FAILED; a print that ended while NERV was not looking, or while the
 * printer was off, is not told. The time is the watch's own, so it is said only for a print seen from its start.
 */
const MINUTE = 60_000;
const ACTIVE = new Set(['PREPARE', 'SLICING', 'RUNNING', 'PAUSE']);
/** A print seen at or before this share is seen from its start. */
const FROM_START = 5;
/** Asked often enough to tell the end soon while a print runs, rarely otherwise (docs/decisions/bambu-print-handoff.md). */
const WHILE_PRINTING = MINUTE;
const OTHERWISE = 5 * MINUTE;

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

/** Starts the watch on `read`; `notice` tells the owner as an important notice (Telegram per F-249's levels). */
export function startPrintEndWatch(
  read: () => Promise<PrinterReading>,
  notice: (text: string) => void,
  language: () => 'it' | 'en',
): PrintEndWatch {
  const watch = new PrintEndWatch({ read, notify: notice, language });
  watch.start();
  return watch;
}

export type PrintEnd = 'finished' | 'failed' | 'stopped';

export interface PrintEndNotice {
  end: PrintEnd;
  /** Minutes the print took, and the minutes the printer estimated when it started; both only for a print seen from its start. */
  tookMin?: number;
  estimateMin?: number;
}

export function printEndText(n: PrintEndNotice, language: 'it' | 'en'): string {
  const times =
    n.tookMin === undefined
      ? ''
      : language === 'it'
        ? ` Durata ${n.tookMin} min${n.estimateMin === undefined ? '' : `, stimati ${n.estimateMin}`}.`
        : ` Took ${n.tookMin} min${n.estimateMin === undefined ? '' : `, estimated ${n.estimateMin}`}.`;
  const head =
    language === 'it'
      ? { finished: 'La stampa è finita.', failed: 'La stampa è fallita.', stopped: 'La stampa è stata fermata.' }
      : { finished: 'The print is finished.', failed: 'The print failed.', stopped: 'The print was stopped.' };
  return `${head[n.end]}${times}`;
}

export interface PrintEndHost {
  read(): Promise<PrinterReading>;
  /** Hands the owner's notice to the inbox, as an important one. */
  notify(text: string): void;
  language(): 'it' | 'en';
  now?(): number;
}

export class PrintEndWatch {
  private readonly host: PrintEndHost;
  private seen: { at: number; estimateMin?: number } | undefined;
  private busy = false;
  private next = 0;
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(host: PrintEndHost) {
    this.host = host;
  }

  /** One look, when it is due. A print that is not read (the printer is off or does not answer) is looked for again. */
  async tick(): Promise<void> {
    const now = this.host.now?.() ?? Date.now();
    if (this.busy || now < this.next) return;
    this.busy = true;
    try {
      const reading = await this.host.read().catch((): PrinterReading => ({ state: 'UNREADABLE' }));
      this.look(reading, now);
      this.next = now + (this.seen ? WHILE_PRINTING : OTHERWISE);
    } finally {
      this.busy = false;
    }
  }

  private look(reading: PrinterReading, now: number): void {
    const { state, percent, minutesLeft } = reading;
    if (ACTIVE.has(state)) {
      if (!this.seen) {
        const start = percent !== undefined && percent <= FROM_START && minutesLeft !== undefined;
        this.seen = {
          at: now,
          ...(start ? { estimateMin: Math.round(minutesLeft / (1 - percent / 100)) } : {}),
        };
      }
      return;
    }
    // A printer that does not answer, or says nothing of its state, leaves the print as it was seen.
    if (state !== 'FINISH' && state !== 'FAILED' && state !== 'IDLE') return;
    const seen = this.seen;
    this.seen = undefined;
    if (!seen || state === 'IDLE') return;
    const end: PrintEnd = state === 'FINISH' ? 'finished' : printFailed(reading) ? 'failed' : 'stopped';
    const fromStart = seen.estimateMin !== undefined;
    this.host.notify(
      printEndText(
        { end, ...(fromStart ? { tookMin: Math.round((now - seen.at) / MINUTE), estimateMin: seen.estimateMin } : {}) },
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
