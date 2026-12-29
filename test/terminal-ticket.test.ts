import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RequestError, Session, type SessionDeps } from '../web/src/session.ts';
import { TICKET_TIMEOUT_MS, TicketWaiter, type TicketTimers } from '../web/src/terminal-ticket.ts';

function manualTimers() {
  const due = new Map<number, { run: () => void; ms: number }>();
  let next = 0;
  const timers: TicketTimers = {
    set: (run, ms) => {
      const id = ++next;
      due.set(id, { run, ms });
      return id;
    },
    clear: (handle) => {
      due.delete(handle as number);
    },
  };
  return { timers, due };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function sessionDeps(fetchImpl: typeof fetch): SessionDeps {
  const storage = () => ({
    getItem: () => null,
    setItem: () => {},
    removeItem: () => {},
  });
  return {
    fetch: fetchImpl,
    appStorage: storage,
    tabStorage: storage,
    installed: false,
    userAgent: 'Mozilla/5.0',
  };
}

test('B-607-T03: a quick ticket answer returns it, clears the timer and does not abort', async () => {
  const { timers, due } = manualTimers();
  const waiter = new TicketWaiter(TICKET_TIMEOUT_MS, timers);
  let seen: AbortSignal | undefined;
  const asked = waiter.ask((signal) => {
    seen = signal;
    return Promise.resolve('ticket-one');
  });
  assert.equal(due.size, 1);
  assert.equal([...due.values()][0]?.ms, 10_000);
  assert.deepEqual(await asked, { kind: 'ok', ticket: 'ticket-one' });
  assert.equal(due.size, 0);
  assert.equal(seen?.aborted, false);
});

test('B-607-T03: a held ticket times out with an abort signal and ignores a late answer', async () => {
  const { timers, due } = manualTimers();
  const waiter = new TicketWaiter(TICKET_TIMEOUT_MS, timers);
  const held = deferred<string>();
  const signals: AbortSignal[] = [];
  const asked = waiter.ask((signal) => {
    signals.push(signal);
    return held.promise;
  });
  assert.equal(due.size, 1);
  const [entry] = [...due.values()];
  assert.equal(entry?.ms, 10_000);
  entry?.run();
  assert.deepEqual(await asked, { kind: 'timeout' });
  assert.equal(due.size, 0);
  assert.equal(signals[0]?.aborted, true);
  assert.equal((signals[0]?.reason as Error | undefined)?.name, 'TimeoutError');

  // A late answer after the limit changes nothing and leaves no timer behind.
  held.resolve('late-ticket');
  await Promise.resolve();
  assert.equal(due.size, 0);
});

test('B-607-T03: starting again cancels the earlier wait and ignores its late answer', async () => {
  const { timers, due } = manualTimers();
  const waiter = new TicketWaiter(TICKET_TIMEOUT_MS, timers);
  const first = deferred<string>();
  const second = deferred<string>();
  const signals: AbortSignal[] = [];

  const one = waiter.ask((signal) => {
    signals.push(signal);
    return first.promise;
  });
  const two = waiter.ask((signal) => {
    signals.push(signal);
    return second.promise;
  });
  assert.deepEqual(await one, { kind: 'cancelled' });
  assert.equal(signals[0]?.aborted, true);
  assert.equal(signals[1]?.aborted, false);
  assert.equal(due.size, 1);

  first.resolve('stale-ticket');
  second.resolve('fresh-ticket');
  assert.deepEqual(await two, { kind: 'ok', ticket: 'fresh-ticket' });
  assert.equal(due.size, 0);
});

test('B-607-T03: closing while waiting leaves no timer and aborts the request', async () => {
  const { timers, due } = manualTimers();
  const waiter = new TicketWaiter(TICKET_TIMEOUT_MS, timers);
  const held = deferred<string>();
  let seen: AbortSignal | undefined;
  const asked = waiter.ask((signal) => {
    seen = signal;
    return held.promise;
  });
  assert.equal(due.size, 1);
  waiter.cancel();
  assert.deepEqual(await asked, { kind: 'cancelled' });
  assert.equal(due.size, 0);
  assert.equal(seen?.aborted, true);

  held.resolve('after-close');
  await Promise.resolve();
  assert.equal(due.size, 0);
});

test('B-607-T03: an error before the limit clears the timer and returns the error', async () => {
  const { timers, due } = manualTimers();
  const waiter = new TicketWaiter(TICKET_TIMEOUT_MS, timers);
  const fault = new RequestError(503, 'Service unavailable');
  let seen: AbortSignal | undefined;
  const asked = await waiter.ask((signal) => {
    seen = signal;
    return Promise.reject(fault);
  });
  assert.deepEqual(asked, { kind: 'error', error: fault });
  assert.equal(due.size, 0);
  assert.equal(seen?.aborted, false);

  const syncFault = new Error('boom');
  const syncAsked = await waiter.ask(() => {
    throw syncFault;
  });
  assert.deepEqual(syncAsked, { kind: 'error', error: syncFault });
  assert.equal(due.size, 0);
});

test('B-607-T03: Session aborts a held ticket cleanly and sends a new one on retry', async () => {
  const { timers, due } = manualTimers();
  const waiter = new TicketWaiter(TICKET_TIMEOUT_MS, timers);
  const seen: { url: string; aborted: boolean }[] = [];
  const session = new Session(
    sessionDeps(async (input, init) => {
      const record = { url: String(input), aborted: false };
      seen.push(record);
      if (seen.length === 1) {
        const signal = init?.signal;
        return new Promise<Response>((_ok, fail) => {
          if (!signal) return;
          signal.addEventListener('abort', () => {
            record.aborted = true;
            fail(signal.reason);
          });
        });
      }
      return Response.json({ ticket: 'fresh-ticket' });
    }),
  );
  await session.signIn('a'.repeat(32));
  session.updating.set('running');

  const path = 'terminals/t1/ticket';
  const askTicket = () =>
    waiter.ask(async (signal) => {
      const { ticket } = (await session.request(path, { method: 'POST', signal }, true)) as { ticket: string };
      return ticket;
    });

  const first = askTicket();
  assert.equal(seen.length, 1);
  assert.equal(session.sending(), true);
  [...due.values()][0]?.run();
  assert.deepEqual(await first, { kind: 'timeout' });
  await new Promise((done) => setImmediate(done));
  assert.equal(seen[0]?.aborted, true);
  assert.equal(session.updating(), 'running', 'a timed-out ticket does not mark NERV as gone');
  assert.equal(session.sending(), false);

  const second = await askTicket();
  assert.deepEqual(second, { kind: 'ok', ticket: 'fresh-ticket' });
  assert.equal(seen.length, 2);
  assert.equal(session.resent(), false);
  assert.equal(due.size, 0);
});

test('TicketWaiter.ticket tells the base that the page knows drawn replay sizes, with the unguarded key when given', async () => {
  const bodies: string[] = [];
  const session = new Session(
    sessionDeps(async (_input, init) => {
      bodies.push(String(init?.body ?? ''));
      return Response.json({ ticket: 't-drawn' });
    }),
  );
  await session.signIn('a'.repeat(32));
  const waiter = new TicketWaiter(TICKET_TIMEOUT_MS, manualTimers().timers);
  assert.deepEqual(await waiter.ticket(session, 'term-1'), { kind: 'ok', ticket: 't-drawn' });
  assert.deepEqual(await waiter.ticket(session, 'term-2', 'key-2'), { kind: 'ok', ticket: 't-drawn' });
  assert.deepEqual(
    bodies.map((b) => JSON.parse(b) as unknown),
    [{ drawn: true }, { drawn: true, key: 'key-2' }],
  );
});
