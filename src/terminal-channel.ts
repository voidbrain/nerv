/**
 * F-174-T72: authenticated framed Unix socket channel (docs/decisions/terminal-host-job.md).
 * Mutual HMAC-SHA256 proof with role words and challenges precedes 4-byte length-prefixed frames.
 * Holds no terminal logic.
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { createConnection, createServer, type Socket } from 'node:net';
import { dirname } from 'node:path';

/** Protocol version carried in hello and HMAC proof; changes only when frame meanings change. */
export const TERMINAL_PROTOCOL = 1;
export const MAX_FRAME_BYTES = 1024 * 1024;
export const MAX_AUTH_LINE = 1024;
export const AUTH_TIMEOUT_MS = 2_000;
export const MAX_WAITING = 4;
export const SECRET_BYTES = 32;
/** What was said last still leaves before a connection is cut. */
export const LAST_WORDS_MS = 50;

const HOST_ROLE = 'nerv-terminal-host';
const CLIENT_ROLE = 'nerv-terminal-client';
const HEX64 = /^[0-9a-f]{64}$/;

/** Small base of frame kinds that never changes across protocol versions. */
export const BASE_KINDS = {
  list: 1,
  listed: 2,
  close: 3,
  endAll: 4,
  exit: 5,
  takeExit: 6,
} as const;

export type FrameKindMap = Readonly<Record<number, 'json' | 'bytes'>>;

export interface ChannelFrame {
  kind: number;
  json?: Record<string, unknown>;
  bytes?: Buffer;
}

export interface FrameChannel {
  readonly protocol: number;
  sendJson(kind: number, body: Record<string, unknown>): void;
  sendBytes(kind: number, data: Buffer): void;
  listen(onFrame: (frame: ChannelFrame) => void, onClose: () => void): void;
  close(): void;
  destroy(): void;
}

export interface ChannelServer {
  readonly secret: Buffer;
  close(): Promise<void>;
}

export function channelProof(
  secret: Buffer,
  role: string,
  hostChallenge: string,
  clientChallenge: string,
  protocol: number,
): Buffer {
  return createHmac('sha256', secret).update(`${role}\0${hostChallenge}\0${clientChallenge}\0${protocol}`).digest();
}

function writeSecret(secretPath: string): Buffer {
  const secret = randomBytes(SECRET_BYTES);
  const tmp = `${secretPath}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  const fd = openSync(tmp, 'w', 0o600);
  try {
    writeFileSync(fd, secret);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, secretPath);
  if (process.platform !== 'win32') {
    const dir = openSync(dirname(secretPath), 'r');
    try {
      fsyncSync(dir);
    } finally {
      closeSync(dir);
    }
  }
  return secret;
}

export function readSecret(secretPath: string): Buffer {
  const secret = readFileSync(secretPath);
  if (secret.length !== SECRET_BYTES) throw new Error('Terminal channel secret has invalid length.');
  return secret;
}

/** Packs a short UTF-8 tag and raw bytes into one bytes frame payload. */
export function packBytes(tag: string, data: Buffer): Buffer {
  const tagBytes = Buffer.from(tag, 'utf8');
  if (tagBytes.length === 0 || tagBytes.length > 256) throw new Error('Invalid frame tag.');
  const out = Buffer.allocUnsafe(2 + tagBytes.length + data.length);
  out.writeUInt16BE(tagBytes.length, 0);
  tagBytes.copy(out, 2);
  data.copy(out, 2 + tagBytes.length);
  return out;
}

export function unpackBytes(payload: Buffer): { tag: string; data: Buffer } | undefined {
  if (payload.length < 3) return undefined;
  const tagLen = payload.readUInt16BE(0);
  if (tagLen === 0 || tagLen > 256 || 2 + tagLen > payload.length) return undefined;
  return { tag: payload.subarray(2, 2 + tagLen).toString('utf8'), data: payload.subarray(2 + tagLen) };
}

function encodeFrame(kind: number, body: Buffer): Buffer {
  const len = 1 + body.length;
  if (len > MAX_FRAME_BYTES) throw new Error('Frame exceeds 1 MB limit.');
  const out = Buffer.allocUnsafe(4 + len);
  out.writeUInt32BE(len, 0);
  out[4] = kind;
  body.copy(out, 5);
  return out;
}

function parsePlainObject(text: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

function exactKeys(obj: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(obj);
  return actual.length === keys.length && keys.every((k) => Object.hasOwn(obj, k));
}

function verifyHexProof(suppliedHex: unknown, expected: Buffer): boolean {
  if (typeof suppliedHex !== 'string' || !HEX64.test(suppliedHex)) return false;
  const supplied = Buffer.from(suppliedHex, 'hex');
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

function createFrameChannel(socket: Socket, kinds: FrameKindMap, protocol: number, initial: Buffer): FrameChannel {
  let buf: Buffer = initial;
  let closed = false;
  let started = false;
  let onFrame: (frame: ChannelFrame) => void = () => {};
  let onClose: () => void = () => {};

  const finish = () => {
    if (closed) return;
    closed = true;
    onClose();
  };
  const fail = () => {
    socket.destroy();
    finish();
  };
  const drain = () => {
    while (!closed && buf.length >= 4) {
      const len = buf.readUInt32BE(0);
      if (len < 1 || len > MAX_FRAME_BYTES) return fail();
      if (buf.length < 4 + len) return;
      const kind = buf[4]!;
      const mode = kinds[kind];
      if (!mode) return fail();
      const payload = buf.subarray(5, 4 + len);
      buf = buf.subarray(4 + len);
      if (mode === 'json') {
        const json = parsePlainObject(payload.toString('utf8'));
        if (!json) return fail();
        onFrame({ kind, json });
      } else {
        onFrame({ kind, bytes: Buffer.from(payload) });
      }
    }
  };

  // Pause until the caller attaches its frame handler so pipelined frames are never lost.
  socket.pause();
  socket.on('error', () => finish());
  socket.once('close', () => finish());

  return {
    protocol,
    sendJson(kind, body) {
      if (!closed && !socket.destroyed) socket.write(encodeFrame(kind, Buffer.from(JSON.stringify(body), 'utf8')));
    },
    sendBytes(kind, data) {
      if (!closed && !socket.destroyed) socket.write(encodeFrame(kind, data));
    },
    listen(hear, hearClose) {
      onFrame = hear;
      onClose = hearClose;
      if (closed) return onClose();
      if (started) return;
      started = true;
      socket.on('data', (chunk: Buffer) => {
        buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
        drain();
      });
      drain();
      if (!closed) socket.resume();
    },
    close() {
      if (!socket.destroyed) socket.end();
    },
    destroy() {
      socket.destroy();
      finish();
    },
  };
}

/** Reads one newline-delimited JSON line at a time before proof, enforcing MAX_AUTH_LINE bytes per line. */
class LineReader {
  private buf: Buffer = Buffer.alloc(0);

  append(chunk: Buffer): void {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
  }

  nextLine(): string | 'overflow' | undefined {
    const nl = this.buf.indexOf(0x0a);
    if (nl < 0) return this.buf.length > MAX_AUTH_LINE ? 'overflow' : undefined;
    if (nl > MAX_AUTH_LINE) return 'overflow';
    const line = this.buf.subarray(0, nl).toString('utf8');
    this.buf = this.buf.subarray(nl + 1);
    return line;
  }

  rest(): Buffer {
    return this.buf;
  }
}

export async function listenChannel(options: {
  socketPath: string;
  secretPath: string;
  protocol?: number;
  kinds: FrameKindMap;
  authTimeoutMs?: number;
  maxWaiting?: number;
  onClient: (channel: FrameChannel) => void;
}): Promise<ChannelServer> {
  const protocol = options.protocol ?? TERMINAL_PROTOCOL;
  const authTimeoutMs = options.authTimeoutMs ?? AUTH_TIMEOUT_MS;
  const maxWaiting = options.maxWaiting ?? MAX_WAITING;

  const dir = dirname(options.socketPath);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  mkdirSync(dirname(options.secretPath), { recursive: true, mode: 0o700 });

  const secret = writeSecret(options.secretPath);
  const existing = lstatSync(options.socketPath, { throwIfNoEntry: false });
  if (existing) {
    if (!existing.isSocket()) throw new Error('Refusing to remove non-socket at terminal socket path.');
    unlinkSync(options.socketPath);
  }

  const waiting = new Set<Socket>();
  const open = new Set<Socket>();
  const server = createServer((socket) => {
    open.add(socket);
    socket.once('close', () => open.delete(socket));
    socket.on('error', () => socket.destroy());
    if (waiting.size >= maxWaiting) {
      socket.destroy();
      return;
    }
    waiting.add(socket);
    const timer = setTimeout(() => socket.destroy(), authTimeoutMs);
    timer.unref();
    const dropWait = () => {
      clearTimeout(timer);
      waiting.delete(socket);
    };
    socket.once('close', dropWait);

    const hostChallenge = randomBytes(32).toString('hex');
    let clientChallenge = '';
    let stage: 'hello' | 'proof' | 'done' = 'hello';
    const reader = new LineReader();

    const onData = (chunk: Buffer) => {
      reader.append(chunk);
      for (;;) {
        const line = reader.nextLine();
        if (line === undefined) return;
        const msg = line === 'overflow' ? undefined : parsePlainObject(line);
        if (!msg) return void socket.destroy();
        if (stage === 'hello') {
          if (
            !exactKeys(msg, ['protocol', 'challenge']) ||
            msg.protocol !== protocol ||
            typeof msg.challenge !== 'string' ||
            !HEX64.test(msg.challenge)
          )
            return void socket.destroy();
          clientChallenge = msg.challenge;
          stage = 'proof';
          const proof = channelProof(secret, HOST_ROLE, hostChallenge, clientChallenge, protocol).toString('hex');
          socket.write(`${JSON.stringify({ proof })}\n`);
        } else if (stage === 'proof') {
          const expected = channelProof(secret, CLIENT_ROLE, hostChallenge, clientChallenge, protocol);
          if (!exactKeys(msg, ['proof']) || !verifyHexProof(msg.proof, expected)) return void socket.destroy();
          stage = 'done';
          socket.off('data', onData);
          socket.off('close', dropWait);
          dropWait();
          options.onClient(createFrameChannel(socket, options.kinds, protocol, reader.rest()));
          return;
        }
      }
    };

    socket.on('data', onData);
    socket.write(`${JSON.stringify({ protocol, challenge: hostChallenge })}\n`);
  });

  await new Promise<void>((done, fail) => {
    server.once('error', fail);
    server.listen(options.socketPath, () => {
      server.off('error', fail);
      try {
        chmodSync(options.socketPath, 0o600);
        done();
      } catch (e) {
        fail(e);
      }
    });
  });

  let closed = false;
  return {
    secret,
    close: () =>
      new Promise<void>((done) => {
        if (closed) return done();
        closed = true;
        for (const s of waiting) s.destroy();
        waiting.clear();
        // Node removes the socket file itself. A client has a moment to read a goodbye; it cannot hold the end up.
        server.close(() => done());
        setTimeout(() => open.forEach((s) => s.destroy()), LAST_WORDS_MS);
      }),
  };
}

export function connectChannel(options: {
  socketPath: string;
  secret: Buffer;
  protocol?: number;
  kinds: FrameKindMap;
  baseKinds?: FrameKindMap;
  authTimeoutMs?: number;
}): Promise<{ channel: FrameChannel; protocol: number; matched: boolean }> {
  const expectedProtocol = options.protocol ?? TERMINAL_PROTOCOL;
  const authTimeoutMs = options.authTimeoutMs ?? AUTH_TIMEOUT_MS;
  if (options.secret.length !== SECRET_BYTES) {
    return Promise.reject(new Error('Terminal channel authentication failed.'));
  }

  return new Promise((resolve, reject) => {
    const socket = createConnection(options.socketPath);
    let settled = false;
    const fail = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      reject(new Error('Terminal channel authentication failed.'));
    };

    const timer = setTimeout(fail, authTimeoutMs);
    timer.unref();
    socket.once('error', fail);
    socket.once('close', fail);

    const reader = new LineReader();
    let stage: 'hello' | 'proof' = 'hello';
    let hostProtocol = 0;
    let hostChallenge = '';
    const clientChallenge = randomBytes(32).toString('hex');

    const onData = (chunk: Buffer) => {
      reader.append(chunk);
      for (;;) {
        const line = reader.nextLine();
        if (line === undefined) return;
        const msg = line === 'overflow' ? undefined : parsePlainObject(line);
        if (!msg) return fail();
        if (stage === 'hello') {
          if (
            !exactKeys(msg, ['protocol', 'challenge']) ||
            typeof msg.protocol !== 'number' ||
            !Number.isSafeInteger(msg.protocol) ||
            msg.protocol < 1 ||
            typeof msg.challenge !== 'string' ||
            !HEX64.test(msg.challenge)
          )
            return fail();
          hostProtocol = msg.protocol;
          hostChallenge = msg.challenge;
          stage = 'proof';
          // For the base, the proof uses the protocol number the host named.
          socket.write(`${JSON.stringify({ protocol: hostProtocol, challenge: clientChallenge })}\n`);
        } else {
          const expected = channelProof(options.secret, HOST_ROLE, hostChallenge, clientChallenge, hostProtocol);
          if (!exactKeys(msg, ['proof']) || !verifyHexProof(msg.proof, expected)) return fail();
          const clientProof = channelProof(
            options.secret,
            CLIENT_ROLE,
            hostChallenge,
            clientChallenge,
            hostProtocol,
          ).toString('hex');
          socket.write(`${JSON.stringify({ proof: clientProof })}\n`);
          settled = true;
          clearTimeout(timer);
          socket.off('data', onData);
          socket.off('error', fail);
          socket.off('close', fail);
          const matched = hostProtocol === expectedProtocol;
          const activeKinds = matched ? options.kinds : (options.baseKinds ?? options.kinds);
          resolve({
            channel: createFrameChannel(socket, activeKinds, hostProtocol, reader.rest()),
            protocol: hostProtocol,
            matched,
          });
          return;
        }
      }
    };

    socket.on('data', onData);
  });
}
