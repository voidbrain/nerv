import type { Session } from './session.ts';

/** B-607-T03: how long a terminal window waits for its one-time ticket before giving up. */
export const TICKET_TIMEOUT_MS = 10_000;

/**
 * F-174-T73: the question for the person at the Mac about opening a `folder`, or showing a `terminal`, without the
 * guard. Its digits come from the service; this page and the Mac's own dialog show them.
 */
export const macQuestion = (session: Session, about: { folder: string } | { terminal: string }) =>
  session.request('terminals/question', { method: 'POST', body: JSON.stringify(about) }, true) as Promise<{
    question: string;
    code: string;
  }>;

export type TicketOutcome =
  { kind: 'ok'; ticket: string } | { kind: 'timeout' } | { kind: 'cancelled' } | { kind: 'error'; error: unknown };

export interface TicketTimers {
  set(run: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

const defaultTimers: TicketTimers = {
  set: (run, ms) => setTimeout(run, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/**
 * B-607-T03: one in-flight ticket request per terminal window, with a time limit and cancellation.
 * Starting again, timing out, or closing aborts the request and clears its timer; a late answer is ignored.
 */
export class TicketWaiter {
  private current: { abort: () => void } | undefined;
  private readonly limitMs: number;
  private readonly timers: TicketTimers;

  constructor(limitMs = TICKET_TIMEOUT_MS, timers: TicketTimers = defaultTimers) {
    this.limitMs = limitMs;
    this.timers = timers;
  }

  cancel(): void {
    this.current?.abort();
  }

  /** Asks for a one-time socket ticket and tells the base that this page knows `drawn` replay sizes. */
  ticket(session: Session, id: string, key?: string): Promise<TicketOutcome> {
    const body = JSON.stringify({ drawn: true, ...(key !== undefined && { key }) });
    return this.ask(async (signal) => {
      const { ticket } = (await session.request(`terminals/${id}/ticket`, { method: 'POST', signal, body }, true)) as {
        ticket: string;
      };
      return ticket;
    });
  }

  ask(request: (signal: AbortSignal) => Promise<string>): Promise<TicketOutcome> {
    this.cancel();
    const controller = new AbortController();
    return new Promise<TicketOutcome>((resolve) => {
      // Only the first outcome counts: a promise settles once.
      const finish = (outcome: TicketOutcome) => {
        this.timers.clear(timer);
        if (this.current === entry) this.current = undefined;
        resolve(outcome);
      };
      const entry = {
        abort: () => {
          finish({ kind: 'cancelled' });
          controller.abort();
        },
      };
      this.current = entry;
      const timer = this.timers.set(() => {
        finish({ kind: 'timeout' });
        // TimeoutError keeps Session from marking NERV as gone during an update.
        controller.abort(new DOMException('Ticket timed out', 'TimeoutError'));
      }, this.limitMs);
      let pending: Promise<string>;
      try {
        pending = request(controller.signal);
      } catch (error) {
        finish({ kind: 'error', error });
        return;
      }
      pending.then(
        (ticket) => finish({ kind: 'ok', ticket }),
        (error: unknown) => finish({ kind: 'error', error }),
      );
    });
  }
}
