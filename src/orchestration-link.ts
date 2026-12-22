/**
 * F-193-T13: a piece's model call. The turns run in the nervous process, beside the ledger; the models are the brain's,
 * and only the coordinator may call it. So the nervous process sends its question to the coordinator (PieceModelLink),
 * which asks the brain and returns the answer (PieceModelRelay). An abort takes the same way, up to the model's
 * connection. Plain TypeScript over injected senders.
 */
import { randomUUID } from 'node:crypto';
import { MODEL_TIMEOUT_MS } from './model.ts';
import type { PieceModelAsk, PieceModelReply } from './orchestration-turns.ts';

export type PieceMessage = { nerv: 'piece-ask'; id: string; ask: PieceModelAsk } | { nerv: 'piece-abort'; id: string };

export class PieceModelLink {
  private readonly send: (message: PieceMessage) => void;
  private readonly waiting = new Map<string, (reply: PieceModelReply) => void>();
  constructor(send: (message: PieceMessage) => void) {
    this.send = send;
  }

  readonly ask = async (ask: PieceModelAsk, signal: AbortSignal): Promise<PieceModelReply> => {
    signal.throwIfAborted();
    const id = randomUUID();
    // The coordinator answers within its own limit; the timeout only covers a coordinator that never does.
    const stop = AbortSignal.any([signal, AbortSignal.timeout(MODEL_TIMEOUT_MS + 10_000)]);
    let onAbort = () => {};
    try {
      return await new Promise<PieceModelReply>((resolve, reject) => {
        onAbort = () => {
          this.send({ nerv: 'piece-abort', id });
          reject(new Error('The model call was aborted.'));
        };
        stop.addEventListener('abort', onAbort, { once: true });
        this.waiting.set(id, resolve);
        this.send({ nerv: 'piece-ask', id, ask });
      });
    } finally {
      stop.removeEventListener('abort', onAbort);
      this.waiting.delete(id);
    }
  };

  /** The coordinator's answer; one nobody waits for any more is dropped. */
  answered({ id, ...reply }: PieceModelReply & { id: string }): void {
    this.waiting.get(id)?.(reply as PieceModelReply);
  }
}

export interface PieceRelayHost {
  call(params: PieceModelAsk & { callId: string }): Promise<unknown>;
  abort(callId: string): void;
  reply(reply: PieceModelReply & { id: string }): Promise<unknown>;
}

export class PieceModelRelay {
  private readonly host: PieceRelayHost;
  private readonly live = new Set<string>();
  constructor(host: PieceRelayHost) {
    this.host = host;
  }

  async handle(message: PieceMessage): Promise<void> {
    const { id } = message;
    if (message.nerv === 'piece-abort') {
      if (this.live.delete(id)) this.host.abort(id);
      return;
    }
    this.live.add(id);
    const reply = await this.host.call({ ...message.ask, callId: id }).then(
      (r) => r as PieceModelReply,
      (e: unknown): PieceModelReply => ({ error: e instanceof Error ? e.message : 'The model call failed.' }),
    );
    // An aborted call has nobody waiting for its answer.
    if (this.live.delete(id)) await this.host.reply({ ...reply, id }).catch(() => undefined);
  }
}
