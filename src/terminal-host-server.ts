/**
 * F-174-T72: standalone terminal host listening on a Unix socket (docs/decisions/terminal-host-job.md).
 * Imports only node:*, ./terminal-channel.ts and ./terminal-pty.ts so a versioned copy under
 * terminals/host-<hash>/ runs self-contained across NERV updates. Nothing typed or shown reaches disk or a log.
 */
import { randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import {
  BASE_KINDS,
  LAST_WORDS_MS,
  TERMINAL_PROTOCOL,
  listenChannel,
  packBytes,
  unpackBytes,
  type ChannelFrame,
  type FrameChannel,
  type FrameKindMap,
} from './terminal-channel.ts';
import { PtyPool, type NodePty } from './terminal-pty.ts';

export const HOST_SERVER_FLAG = '--nerv-terminal-host-server';
export const MAX_NOTE_BYTES = 16 * 1024;
/** Every terminal goes in one frame, of 1 MB at most: what their notes take in it, and the rest of each. */
const MAX_LIST_BYTES = 960 * 1024;
const SUMMARY_BYTES = 2048;
const MAX_NAME = 100;
const KEEP_BYTES = 256 * 1024;
const CHUNK_BYTES = 64 * 1024;
const IDLE_END_MS = 60_000;
const MAX_WAIT_MS = 24 * 60 * 60_000;
/** How long a signal waits for a shell that is being started; launchd gives 5 seconds for everything. */
const OPENING_MS = 1_000;
const MAX_TIMEOUT_MS = 2_147_483_647;

/** Frame kinds of protocol 1 (base kinds 1-6 never change; protocol 1 kinds start at 16). */
export const HOST_KINDS = {
  ...BASE_KINDS,
  join: 16,
  joined: 17,
  open: 18,
  opened: 19,
  failed: 20,
  input: 21,
  data: 22,
  kept: 23,
  taken: 24,
  resize: 25,
  front: 26,
  goodbye: 27,
  log: 28,
  ready: 29,
} as const;

export const BASE_KIND_MODES: FrameKindMap = {
  [BASE_KINDS.list]: 'json',
  [BASE_KINDS.listed]: 'json',
  [BASE_KINDS.close]: 'json',
  [BASE_KINDS.endAll]: 'json',
  [BASE_KINDS.exit]: 'json',
  [BASE_KINDS.takeExit]: 'json',
};

export const HOST_KIND_MODES: FrameKindMap = {
  ...BASE_KIND_MODES,
  [HOST_KINDS.join]: 'json',
  [HOST_KINDS.joined]: 'json',
  [HOST_KINDS.open]: 'json',
  [HOST_KINDS.opened]: 'json',
  [HOST_KINDS.failed]: 'json',
  [HOST_KINDS.input]: 'bytes',
  [HOST_KINDS.data]: 'bytes',
  [HOST_KINDS.kept]: 'bytes',
  [HOST_KINDS.taken]: 'json',
  [HOST_KINDS.resize]: 'json',
  [HOST_KINDS.front]: 'json',
  [HOST_KINDS.goodbye]: 'json',
  [HOST_KINDS.log]: 'json',
  [HOST_KINDS.ready]: 'json',
};

interface HostTerminal {
  id: string;
  note: string;
  cols: number;
  rows: number;
  front: string;
  kept: Buffer[];
  keptBytes: number;
  untaken: Buffer[];
  untakenBytes: number;
  bytesIn: number;
  bytesOut: number;
  /** When it last wrote: an agent's state after a join goes by it. */
  wroteAt: number;
  open: boolean;
  exitCode?: number;
}

export interface HostServerOptions {
  socketPath: string;
  secretPath: string;
  protocol?: number;
  instanceId?: string;
  clock?: () => number;
  idleMs?: number;
  maxWaitMs?: number;
  authTimeoutMs?: number;
  hangUpMs?: number;
  frontMs?: number;
  loadPty?: () => Promise<NodePty>;
  onExit?: () => void;
}

export interface HostServerHandle {
  readonly instance: string;
  checkIdle(): void;
  dropClient(): void;
  close(): Promise<void>;
}

function appendKept(t: HostTerminal, chunk: Buffer): void {
  if (!chunk.length) return;
  t.kept.push(chunk);
  t.keptBytes += chunk.length;
  while (t.keptBytes > KEEP_BYTES) {
    const first = t.kept[0]!;
    const over = t.keptBytes - KEEP_BYTES;
    if (first.length <= over) t.kept.shift();
    else t.kept[0] = first.subarray(over);
    t.keptBytes -= Math.min(first.length, over);
  }
}

function takeFromUntaken(t: HostTerminal, count: number): number {
  let left = Math.min(count, t.untakenBytes);
  let moved = 0;
  while (left > 0 && t.untaken.length) {
    const first = t.untaken[0]!;
    if (first.length <= left) {
      t.untaken.shift();
      appendKept(t, first);
      left -= first.length;
      moved += first.length;
    } else {
      appendKept(t, first.subarray(0, left));
      t.untaken[0] = first.subarray(left);
      moved += left;
      left = 0;
    }
  }
  t.untakenBytes -= moved;
  t.bytesOut += moved;
  return moved;
}

function sendChunked(channel: FrameChannel, kind: number, id: string, buffers: readonly Buffer[]): void {
  for (const buf of buffers) {
    for (let off = 0; off < buf.length; off += CHUNK_BYTES) {
      channel.sendBytes(kind, packBytes(id, buf.subarray(off, Math.min(off + CHUNK_BYTES, buf.length))));
    }
  }
}

const listBytesOf = ({ note }: { note: string }) => Buffer.byteLength(JSON.stringify(note)) + SUMMARY_BYTES;

const isStringRecord = (v: unknown): v is Record<string, string> =>
  Boolean(v && typeof v === 'object' && !Array.isArray(v) && Object.values(v).every((x) => typeof x === 'string'));

const summaryOf = (t: HostTerminal) => ({
  id: t.id,
  note: t.note,
  cols: t.cols,
  rows: t.rows,
  front: t.front,
  bytesIn: t.bytesIn,
  bytesOut: t.bytesOut,
  wroteAt: t.wroteAt,
  open: t.open,
  ...(t.exitCode !== undefined ? { exitCode: t.exitCode } : {}),
});

const exitPayload = (t: HostTerminal) => ({
  id: t.id,
  code: t.exitCode!,
  bytesIn: t.bytesIn,
  bytesOut: t.bytesOut + t.untakenBytes,
});

export async function startHostServer(options: HostServerOptions): Promise<HostServerHandle> {
  const instance = options.instanceId ?? randomUUID();
  const clock = options.clock ?? Date.now;
  const idleMs = options.idleMs ?? IDLE_END_MS;
  const maxWaitMs = options.maxWaitMs ?? MAX_WAIT_MS;
  const terminals = new Map<string, HostTerminal>();

  let currentClient: FrameChannel | undefined;
  let clientJoined = false;
  /** It joined, or listed with the base alone: before, an exit would reach a service that does not know the terminal. */
  let clientListed = false;
  let ending = false;
  let idleTimer: NodeJS.Timeout | undefined;
  let lastOpenEndedAt: number | undefined;
  let emptySince: number | undefined = clock();

  const openCount = () => [...terminals.values()].filter((t) => t.open).length;

  const listBytes = () => [...terminals.values()].reduce((n, t) => n + listBytesOf(t), 0);

  const setClient = (channel: FrameChannel | undefined) => {
    currentClient = channel;
    clientJoined = false;
    clientListed = false;
  };

  /** With `idle` a service sends its opening again, to a new host; on a signal it sees the connection end. */
  const shutdown = async (reason: 'idle' | 'shutdown') => {
    if (ending) return;
    ending = true;
    clearTimeout(idleTimer);
    if (reason === 'shutdown') {
      // A shell that is just being started is hung up as well.
      await Promise.race([turn, new Promise((done) => setTimeout(done, OPENING_MS))]);
      if (pool.size > 0) await new Promise<void>((done) => pool.hangUpAll(done));
    }
    const client = currentClient;
    setClient(undefined);
    if (reason === 'idle') client?.sendJson(HOST_KINDS.goodbye, { reason });
    client?.close();
    await server.close();
    rmSync(options.secretPath, { force: true });
    options.onExit?.();
  };

  const scheduleIdle = () => {
    clearTimeout(idleTimer);
    idleTimer = undefined;
    if (ending) return;
    if (openCount() > 0) {
      emptySince = undefined;
      lastOpenEndedAt = undefined;
      return;
    }
    const now = clock();
    const limit = terminals.size === 0 ? idleMs : maxWaitMs;
    const since = terminals.size === 0 ? (emptySince ??= now) : (lastOpenEndedAt ??= now);
    if (terminals.size > 0) emptySince = undefined;
    const wait = since + limit - now;
    if (wait <= 0) {
      void shutdown('idle');
      return;
    }
    idleTimer = setTimeout(() => scheduleIdle(), Math.min(wait, MAX_TIMEOUT_MS));
    idleTimer.unref();
  };

  const pool = new PtyPool({
    loadPty: options.loadPty,
    hangUpMs: options.hangUpMs,
    frontMs: options.frontMs,
    onEvent(event) {
      if (event.type === 'log') {
        if (currentClient && clientJoined) currentClient.sendJson(HOST_KINDS.log, { line: event.line });
        return;
      }
      const t = terminals.get(event.id);
      if (event.type === 'opened') {
        if (currentClient && clientJoined) currentClient.sendJson(HOST_KINDS.opened, { id: event.id });
      } else if (event.type === 'failed') {
        terminals.delete(event.id);
        scheduleIdle();
        if (currentClient && clientJoined)
          currentClient.sendJson(HOST_KINDS.failed, { id: event.id, error: event.error });
      } else if (event.type === 'data' && t) {
        const copy = Buffer.from(event.data);
        t.untaken.push(copy);
        t.untakenBytes += copy.length;
        t.wroteAt = clock();
        if (currentClient && clientJoined) sendChunked(currentClient, HOST_KINDS.data, event.id, [copy]);
      } else if (event.type === 'front' && t) {
        t.front = event.name.slice(0, MAX_NAME);
        if (currentClient && clientJoined) currentClient.sendJson(HOST_KINDS.front, { id: event.id, name: t.front });
      } else if (event.type === 'exit' && t) {
        t.open = false;
        t.exitCode = event.code;
        if (openCount() === 0) lastOpenEndedAt = clock();
        scheduleIdle();
        if (currentClient && clientListed) currentClient.sendJson(BASE_KINDS.exit, exitPayload(t));
      }
    },
  });

  // Requests execute in arrival order, including writes arriving while a terminal opens.
  let turn: Promise<void> = Promise.resolve();
  // One that fails (a pty that ended meanwhile) stops neither the host nor the next.
  const inTurn = (work: () => void | Promise<void>) => {
    turn = turn.then(work).catch(() => {});
  };
  const handleFrame = (channel: FrameChannel, frame: ChannelFrame) => {
    if (channel !== currentClient || ending) return;
    const { kind, json, bytes } = frame;
    if (kind === BASE_KINDS.list) {
      clientListed = true;
      channel.sendJson(BASE_KINDS.listed, { instance, terminals: [...terminals.values()].map(summaryOf) });
      for (const t of terminals.values()) {
        if (!t.open && t.exitCode !== undefined) channel.sendJson(BASE_KINDS.exit, exitPayload(t));
      }
      return;
    }
    if (kind === BASE_KINDS.close) {
      if (typeof json?.id !== 'string') return channel.destroy();
      const { id } = json as { id: string };
      inTurn(() => pool.close(id));
      return;
    }
    if (kind === BASE_KINDS.endAll) {
      inTurn(() => pool.hangUpAll());
      return;
    }
    if (kind === BASE_KINDS.takeExit) {
      if (typeof json?.id !== 'string') return channel.destroy();
      const t = terminals.get(json.id);
      if (t && !t.open) {
        terminals.delete(json.id);
        scheduleIdle();
      }
      return;
    }
    if (kind === HOST_KINDS.join) {
      clientJoined = true;
      clientListed = true;
      channel.sendJson(HOST_KINDS.joined, { instance, terminals: [...terminals.values()].map(summaryOf) });
      for (const t of terminals.values()) {
        if (t.keptBytes > 0) sendChunked(channel, HOST_KINDS.kept, t.id, t.kept);
        if (t.untakenBytes > 0) sendChunked(channel, HOST_KINDS.data, t.id, t.untaken);
        if (!t.open && t.exitCode !== undefined) channel.sendJson(BASE_KINDS.exit, exitPayload(t));
      }
      channel.sendJson(HOST_KINDS.ready, { instance });
      return;
    }
    if (kind === HOST_KINDS.open) {
      if (
        !json ||
        typeof json.id !== 'string' ||
        !json.id ||
        typeof json.cwd !== 'string' ||
        !Array.isArray(json.command) ||
        !json.command.every((c) => typeof c === 'string') ||
        !isStringRecord(json.env) ||
        !Number.isInteger(json.cols) ||
        !Number.isInteger(json.rows) ||
        (json.note !== undefined && typeof json.note !== 'string')
      )
        return channel.destroy();
      const note = json.note ?? '';
      if (Buffer.byteLength(note, 'utf8') > MAX_NOTE_BYTES || json.id.length > MAX_NAME) {
        const error = 'The id or the note of the terminal is too long.';
        channel.sendJson(HOST_KINDS.failed, { id: json.id.slice(0, MAX_NAME), error });
        return;
      }
      const { id, cwd, env } = json as { id: string; cwd: string; env: Record<string, string> };
      const cols = json.cols as number;
      const rows = json.rows as number;
      const command = json.command as string[];
      inTurn(async () => {
        if (ending) return;
        if (terminals.has(id)) {
          if (currentClient && clientJoined)
            currentClient.sendJson(HOST_KINDS.failed, { id, error: 'A terminal with that id is already open.' });
          return;
        }
        if (listBytes() + listBytesOf({ note }) > MAX_LIST_BYTES) {
          if (currentClient && clientJoined)
            currentClient.sendJson(HOST_KINDS.failed, { id, error: 'The terminal host holds too many terminals.' });
          return;
        }
        terminals.set(id, {
          id,
          note,
          cols,
          rows,
          front: '',
          kept: [],
          keptBytes: 0,
          untaken: [],
          untakenBytes: 0,
          bytesIn: 0,
          bytesOut: 0,
          wroteAt: clock(),
          open: true,
        });
        scheduleIdle();
        await pool.open({ id, cwd, command, env, cols, rows });
      });
      return;
    }
    if (kind === HOST_KINDS.input && bytes) {
      const unpacked = unpackBytes(bytes);
      if (!unpacked) return channel.destroy();
      inTurn(() => {
        const t = terminals.get(unpacked.tag);
        if (!t?.open) return;
        t.bytesIn += unpacked.data.length;
        pool.write(unpacked.tag, unpacked.data);
      });
      return;
    }
    if (kind === HOST_KINDS.resize) {
      if (typeof json?.id !== 'string' || !Number.isInteger(json.cols) || !Number.isInteger(json.rows))
        return channel.destroy();
      const id = json.id;
      const cols = json.cols as number;
      const rows = json.rows as number;
      inTurn(() => {
        const t = terminals.get(id);
        if (!t?.open) return;
        t.cols = cols;
        t.rows = rows;
        pool.resize(id, cols, rows);
      });
      return;
    }
    if (kind === HOST_KINDS.taken) {
      if (
        typeof json?.id !== 'string' ||
        typeof json.bytes !== 'number' ||
        !Number.isSafeInteger(json.bytes) ||
        json.bytes < 0
      )
        return channel.destroy();
      const t = terminals.get(json.id);
      if (!t) return;
      const moved = takeFromUntaken(t, json.bytes);
      if (moved > 0) pool.taken(json.id, moved);
    }
  };

  const server = await listenChannel({
    socketPath: options.socketPath,
    secretPath: options.secretPath,
    protocol: options.protocol ?? TERMINAL_PROTOCOL,
    kinds: HOST_KIND_MODES,
    authTimeoutMs: options.authTimeoutMs,
    onClient(channel) {
      if (ending) {
        channel.close();
        return;
      }
      const previous = currentClient;
      setClient(channel);
      if (previous) {
        previous.sendJson(HOST_KINDS.goodbye, { reason: 'replaced' });
        previous.close();
        setTimeout(() => previous.destroy(), LAST_WORDS_MS).unref();
      }
      channel.listen(
        (frame) => {
          try {
            handleFrame(channel, frame);
          } catch {
            // Whatever one request does, it ends its own connection, never the host with every terminal.
            channel.destroy();
          }
        },
        () => {
          if (currentClient === channel) setClient(undefined);
        },
      );
    },
  });

  scheduleIdle();

  return {
    instance,
    checkIdle: () => scheduleIdle(),
    dropClient: () => {
      const client = currentClient;
      setClient(undefined);
      client?.destroy();
    },
    close: () => shutdown('shutdown'),
  };
}

if (process.argv[2] === HOST_SERVER_FLAG) {
  const socketPath = process.argv[3];
  const secretPath = process.argv[4];
  if (!socketPath || !secretPath) process.exit(1);
  void startHostServer({ socketPath, secretPath, onExit: () => process.exit(0) }).then(
    (handle) => {
      const stop = () => void handle.close();
      process.on('SIGTERM', stop);
      process.on('SIGINT', stop);
    },
    () => process.exit(1),
  );
}
