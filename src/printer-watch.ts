import type { PrinterReading } from './printer-status.ts';

const MINUTE = 60_000;
/** The A1 may be asked for a full report every few minutes at most (docs/decisions/bambu-print-handoff.md). */
const EVERY = 5 * MINUTE;
/** A printer or a base that does not answer is not asked for a report: whether it is back is worth knowing sooner. */
const AWAY = MINUTE;
/** Nobody looked for a while: a reading older than this is not shown. */
const OLD = 15 * MINUTE;

/** F-011-T09: the printer for a small screen. `printerState` null: no printer is set, or it was not read yet. */
export interface PanelPrinter {
  printer: { percent: number; minutes: number } | null;
  printerState: { state: PanelPrinterState; ageS: number } | null;
}
type PanelPrinterState =
  'no-answer' | 'ready' | 'preparing' | 'printing' | 'paused' | 'done' | 'stopped' | 'failed' | 'unknown';

const STATES: Record<string, PanelPrinterState> = {
  // Off, or not on the network: NERV cannot know which. A panel of before shows a word it does not know as no reading.
  OFFLINE: 'no-answer',
  IDLE: 'ready',
  PREPARE: 'preparing',
  SLICING: 'preparing',
  RUNNING: 'printing',
  PAUSE: 'paused',
  FINISH: 'done',
  FAILED: 'stopped',
};
/** The error a Bambu printer reports for a print cancelled at its screen or in the app. */
const CANCELLED = '0300-400C';

/** The printer says FAILED also for a print the owner stopped: it failed only when the printer reports an error of its own. */
export const printFailed = ({ state, faults }: PrinterReading): boolean =>
  state === 'FAILED' && Boolean(faults?.length) && !faults!.includes(CANCELLED);

/** Only the state, the share and the minutes: no name of a print, address or error text goes to the panel. */
export function panelPrinter(reading: PrinterReading | undefined, ageMs: number): PanelPrinter {
  if (!reading || reading.state === 'NONE') return { printer: null, printerState: null };
  // A base that does not answer says nothing about its printer: that is "unknown".
  const known = printFailed(reading) ? 'failed' : Object.hasOwn(STATES, reading.state) && STATES[reading.state];
  const state = ageMs > OLD ? 'unknown' : known || 'unknown';
  const { percent, minutesLeft } = reading;
  const part = state === 'printing' || state === 'paused';
  return {
    printer: part && percent !== undefined && minutesLeft !== undefined ? { percent, minutes: minutesLeft } : null,
    printerState: { state, ageS: Math.max(0, Math.floor(ageMs / 1000)) },
  };
}

/**
 * F-011-T09: keeps the last reading of the printer while somebody looks. `view` never waits: it gives what is known and
 * starts a new reading when that one is due, one at a time. With no panel asking, the printer is left alone.
 */
export class PrinterWatch {
  private last: { at: number; reading: PrinterReading } | undefined;
  private busy = false;
  private readonly read: () => Promise<PrinterReading>;
  private readonly now: () => number;

  constructor(read: () => Promise<PrinterReading>, now: () => number = Date.now) {
    this.read = read;
    this.now = now;
  }

  view(): PanelPrinter {
    const age = this.last ? this.now() - this.last.at : Infinity;
    const away = this.last?.reading.state === 'OFFLINE' || this.last?.reading.state === 'BASE_OFFLINE';
    if (!this.busy && age >= (away ? AWAY : EVERY)) {
      this.busy = true;
      void this.read()
        .catch((): PrinterReading => ({ state: 'UNREADABLE' }))
        .then((reading) => {
          this.last = { at: this.now(), reading };
          this.busy = false;
        });
    }
    return panelPrinter(this.last?.reading, age);
  }
}
