/**
 * F-174-T72: service side of the socket terminal host link (docs/decisions/terminal-host-job.md).
 * Joins with retries, separates a lost connection from a dead host, hands over joined terminals,
 * and falls back to the pipe child outside macOS default ~/.nerv (`startLaunchdHost`).
 * A stop calls `endAllOnHost` when no service answers (src/terminal-end.ts).
 */
import { setTimeout as wait } from 'node:timers/promises';
import { macProbes, type RunProgram } from './apps-state.ts';
import {
  BASE_KINDS,
  LAST_WORDS_MS,
  TERMINAL_PROTOCOL,
  connectChannel,
  packBytes,
  readSecret,
  unpackBytes,
  type FrameChannel,
} from './terminal-channel.ts';
import { BASE_KIND_MODES, HOST_KINDS, HOST_KIND_MODES } from './terminal-host-server.ts';
import { startTerminalHost } from './terminal-host.ts';
import {
  TERMINAL_HOST_LABEL,
  askHostJob,
  ensureHostJob,
  hostSecretPath,
  hostSocketPath,
  usesHostJob,
} from './terminal-launchd.ts';
import type { HostEvent, HostLink, HostRequest, JoinedTerminal, StartHost } from './terminals.ts';

const DEFAULT_RETRY_DELAYS = [100, 250, 500, 1_000, 2_000] as const;
const DEFAULT_START_TIMEOUT_MS = 5_000;
const DEFAULT_JOIN_TIMEOUT_MS = 3_000;
/** What is typed while NERV joins again, each message counted with a little more than its bytes. */
const MAX_HELD_BYTES = 256 * 1024;
const PER_MESSAGE_BYTES = 64;

export interface SocketHostLinkOptions {
  socketPath: string;
  secretPath: string;
  protocol?: number;
  ensureRunning: () => Promise<void>;
  isAlive: () => Promise<boolean>;
  retryDelaysMs?: readonly number[];
  startTimeoutMs?: number;
  joinedWithinMs?: number;
  authTimeoutMs?: number;
  pause?: (ms: number) => Promise<unknown>;
  onLog?: (line: string) => void;
}

function parseJoinedTerminals(raw: unknown): JoinedTerminal[] {
  if (!Array.isArray(raw)) return [];
  const out: JoinedTerminal[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const t = item as Record<string, unknown>;
    if (typeof t.id !== 'string' || typeof t.open !== 'boolean') continue;
    out.push({
      id: t.id,
      note: typeof t.note === 'string' ? t.note : '',
      cols: typeof t.cols === 'number' ? t.cols : 80,
      rows: typeof t.rows === 'number' ? t.rows : 24,
      front: typeof t.front === 'string' ? t.front : '',
      bytesIn: typeof t.bytesIn === 'number' ? t.bytesIn : 0,
      bytesOut: typeof t.bytesOut === 'number' ? t.bytesOut : 0,
      ...(typeof t.wroteAt === 'number' ? { wroteAt: t.wroteAt } : {}),
      open: t.open,
      ...(typeof t.exitCode === 'number' ? { exitCode: t.exitCode } : {}),
    });
  }
  return out;
}

/** Creates a StartHost factory backed by the authenticated Unix socket channel. */
export function createSocketHostLink(options: SocketHostLinkOptions): StartHost {
  const expectedProtocol = options.protocol ?? TERMINAL_PROTOCOL;
  const retryDelays = options.retryDelaysMs ?? DEFAULT_RETRY_DELAYS;
  const startTimeoutMs = options.startTimeoutMs ?? DEFAULT_START_TIMEOUT_MS;
  const joinedWithinMs = options.joinedWithinMs ?? DEFAULT_JOIN_TIMEOUT_MS;
  const pause = options.pause ?? ((ms: number) => wait(ms, undefined, { ref: false }));
  const log = options.onLog ?? ((line: string) => console.log(line));

  return (hear: (event: HostEvent) => void): HostLink => {
    let channel: FrameChannel | undefined;
    let protocolMismatch = false;
    /** Left, stopped, or replaced by a newer service: nothing is sent or joined any more. */
    let over = false;
    let joining: Promise<boolean> | undefined;
    let starting: Promise<void> | undefined;
    /** A host answered once, and `gone` was not said since. */
    let heardJoined = false;
    /** The host has sent all that it kept: from here on what the owner does is sent at once. */
    let whole = false;
    /** What waits for that, in its order. */
    let queued: HostRequest[] = [];
    let queuedBytes = 0;
    let tooMuch = false;
    /** Terminals already told during this join that their held input was dropped. */
    const inputLost = new Set<string>();
    /** Openings without an answer. The service itself asks them again once it hears `joined`. */
    const opening = new Set<string>();

    const active = () => !over;
    const delay = (attempt: number) => pause(retryDelays[Math.min(attempt, retryDelays.length - 1)] ?? 1_000);

    const sendNow = (ch: FrameChannel, message: HostRequest) => {
      if (protocolMismatch) {
        if (message.type === 'close') ch.sendJson(BASE_KINDS.close, { id: message.id });
        else if (message.type === 'endAll') ch.sendJson(BASE_KINDS.endAll, {});
        else if (message.type === 'takeExit') ch.sendJson(BASE_KINDS.takeExit, { id: message.id });
        return;
      }
      if (message.type === 'open') {
        ch.sendJson(HOST_KINDS.open, {
          id: message.id,
          cwd: message.cwd,
          command: message.command,
          env: message.env,
          cols: message.cols,
          rows: message.rows,
          ...(message.note !== undefined ? { note: message.note } : {}),
        });
      } else if (message.type === 'input') {
        ch.sendBytes(HOST_KINDS.input, packBytes(message.id, Buffer.from(message.data)));
      } else if (message.type === 'resize') {
        ch.sendJson(HOST_KINDS.resize, { id: message.id, cols: message.cols, rows: message.rows });
      } else if (message.type === 'taken') {
        ch.sendJson(HOST_KINDS.taken, { id: message.id, bytes: message.bytes });
      } else if (message.type === 'close') {
        ch.sendJson(BASE_KINDS.close, { id: message.id });
      } else if (message.type === 'takeExit') {
        ch.sendJson(BASE_KINDS.takeExit, { id: message.id });
      } else if (message.type === 'endAll') {
        ch.sendJson(BASE_KINDS.endAll, {});
      }
    };

    const forget = () => {
      queued = [];
      queuedBytes = 0;
      tooMuch = false;
      inputLost.clear();
    };
    const hold = (message: HostRequest) => {
      if (message.type !== 'input') {
        // The newest size is enough, and one Close.
        const id = 'id' in message ? message.id : undefined;
        queued = queued.filter((m) => m.type !== message.type || ('id' in m ? m.id : undefined) !== id);
      } else {
        if (tooMuch) {
          if (!inputLost.has(message.id)) {
            inputLost.add(message.id);
            hear({ type: 'inputLost', ids: [message.id] });
          }
          return;
        }
        queuedBytes += message.data.length + PER_MESSAGE_BYTES;
        // Half of what was typed could be another command: then none of it.
        if (queuedBytes > MAX_HELD_BYTES) {
          tooMuch = true;
          const ids: string[] = [];
          for (const m of queued) {
            if (m.type === 'input' && !inputLost.has(m.id)) {
              inputLost.add(m.id);
              ids.push(m.id);
            }
          }
          if (!inputLost.has(message.id)) {
            inputLost.add(message.id);
            ids.push(message.id);
          }
          queued = queued.filter((m) => m.type !== 'input');
          hear({ type: 'inputLost', ids });
          return;
        }
      }
      queued.push(message);
    };

    /** One connection, proof and join; the terminals and their output are heard before it resolves. */
    const connectOnce = async (): Promise<void> => {
      const {
        channel: ch,
        protocol,
        matched,
      } = await connectChannel({
        socketPath: options.socketPath,
        secret: readSecret(options.secretPath),
        protocol: expectedProtocol,
        kinds: HOST_KIND_MODES,
        baseKinds: BASE_KIND_MODES,
        authTimeoutMs: options.authTimeoutMs,
      });
      if (!active()) {
        ch.destroy();
        return;
      }
      let joined = false;
      await new Promise<void>((done, fail) => {
        // A host that proves itself and then says nothing must not hold the service up.
        const late = setTimeout(() => ch.destroy(), joinedWithinMs);
        const ready = (instance: string) => {
          clearTimeout(late);
          joined = true;
          whole = true;
          for (const message of queued) sendNow(ch, message);
          forget();
          hear({ type: 'ready', instance });
          done();
        };
        const isJoined = (json: Record<string, unknown>) => {
          protocolMismatch = !matched;
          channel = ch;
          whole = false;
          heardJoined = true;
          const instance = String(json.instance ?? '');
          const terminals = parseJoinedTerminals(json.terminals);
          for (const { id } of terminals) opening.delete(id);
          hear({ type: 'joined', instance, terminals, protocol, ...(!matched && { protocolMismatch: true as const }) });
          return instance;
        };
        ch.listen(
          ({ kind, json, bytes }) => {
            if (!active()) return;
            if (bytes) {
              const unpacked = unpackBytes(bytes);
              if (unpacked && (kind === HOST_KINDS.kept || kind === HOST_KINDS.data))
                hear({ type: kind === HOST_KINDS.kept ? 'kept' : 'data', id: unpacked.tag, data: unpacked.data });
              return;
            }
            if (!json) return;
            if (kind === HOST_KINDS.goodbye) {
              const idle = json.reason === 'idle' && joined;
              if (json.reason === 'replaced') over = true;
              if (over || idle) channel = undefined;
              if (idle) heardJoined = false;
              ch.destroy();
              if (over) hear({ type: 'replaced' });
              else if (idle) hear({ type: 'idle-goodbye' });
            } else if (kind === HOST_KINDS.joined) isJoined(json);
            else if (kind === BASE_KINDS.listed) ready(isJoined(json));
            else if (kind === HOST_KINDS.ready) ready(String(json.instance ?? ''));
            else if (kind === HOST_KINDS.log && typeof json.line === 'string') log(json.line);
            else if (typeof json.id !== 'string') return;
            else if (kind === HOST_KINDS.opened || kind === HOST_KINDS.failed) {
              opening.delete(json.id);
              if (kind === HOST_KINDS.opened) hear({ type: 'opened', id: json.id });
              else hear({ type: 'failed', id: json.id, error: String(json.error ?? 'Terminal failed.') });
            } else if (kind === HOST_KINDS.front) hear({ type: 'front', id: json.id, name: String(json.name ?? '') });
            else if (kind === BASE_KINDS.exit)
              hear({
                type: 'exit',
                id: json.id,
                code: typeof json.code === 'number' ? json.code : 0,
                ...(typeof json.bytesIn === 'number' ? { bytesIn: json.bytesIn } : {}),
                ...(typeof json.bytesOut === 'number' ? { bytesOut: json.bytesOut } : {}),
              });
          },
          () => {
            clearTimeout(late);
            const lost = channel === ch;
            if (lost) channel = undefined;
            // Before the join was whole, whoever tried it tries again.
            if (lost && active()) hear({ type: 'disconnected' });
            if (!joined) fail(new Error('The terminal host ended the connection.'));
            else if (lost && active()) void joinAgain();
          },
        );
        ch.sendJson(matched ? HOST_KINDS.join : BASE_KINDS.list, {});
      });
    };

    /**
     * Joins the host that runs, with growing pauses, until launchd says that it has no process: only then is it gone.
     * launchd not answering proves nothing.
     */
    const joinAgain = (): Promise<boolean> =>
      (joining ??= (async () => {
        for (let attempt = 0; active() && !channel; attempt++) {
          if (!(await options.isAlive().catch(() => true))) {
            if (!active()) break;
            forget();
            opening.clear();
            heardJoined = false;
            hear({ type: 'gone' });
            return false;
          }
          try {
            await connectOnce();
          } catch {
            if (active()) await delay(attempt);
          }
        }
        return Boolean(channel);
      })().finally(() => (joining = undefined)));

    /** Starts a host for an opening; when none can be reached in time the opening fails. */
    const start = (): Promise<void> =>
      (starting ??= (async () => {
        const end = Date.now() + startTimeoutMs;
        for (let attempt = 0; active() && !channel; attempt++) {
          try {
            await options.ensureRunning();
            await connectOnce();
          } catch {
            if (Date.now() >= end) break;
            await delay(attempt);
          }
        }
        if (channel || !active()) return;
        for (const id of opening) hear({ type: 'failed', id, error: 'Could not reach the terminal host.' });
        opening.clear();
        // Terminals heard of just before the host was lost are not given up.
        if (heardJoined) void joinAgain();
        else forget();
      })().finally(() => (starting = undefined)));

    const leave = async () => {
      over = true;
      forget();
      const ch = channel;
      channel = undefined;
      if (!ch) return;
      // What was sent last still leaves.
      ch.close();
      await wait(LAST_WORDS_MS);
      ch.destroy();
    };

    return {
      send(message) {
        if (!active()) return;
        const { type } = message;
        if (type === 'open') opening.add(message.id);
        if (channel && (whole || type === 'open' || type === 'taken' || type === 'takeExit')) sendNow(channel, message);
        else if (type === 'open') {
          if (!joining) void start();
        }
        // Bytes are confirmed for one connection only: at a join the host sends again what it has no word of.
        else if ((channel || joining || starting) && type !== 'taken') hold(message);
      },
      async joinExisting(timeoutMs = DEFAULT_JOIN_TIMEOUT_MS): Promise<boolean> {
        const joined = joinAgain();
        const late = Symbol('late');
        const first = await Promise.race([joined, wait(timeoutMs, late, { ref: false })]);
        if (first !== late) return first as boolean;
        hear({ type: 'disconnected' });
        return false;
      },
      leave,
      stop: leave,
    };
  };
}

/**
 * Picks the launchd socket host for macOS default ~/.nerv, and the pipe child for every other
 * NERV_HOME or platform.
 */
export function startLaunchdHost(options: {
  home: string;
  sourceRoot: string;
  label?: string;
  node?: string;
  uid?: number;
  userHome?: string;
  platform?: NodeJS.Platform;
  run?: RunProgram;
  pause?: (ms: number) => Promise<unknown>;
}): StartHost {
  if (!usesHostJob(options.home, { platform: options.platform, userHome: options.userHome })) {
    return startTerminalHost;
  }
  const run = options.run ?? macProbes.run;
  const uid = options.uid ?? process.getuid?.() ?? -1;
  const label = options.label ?? TERMINAL_HOST_LABEL;
  return createSocketHostLink({
    socketPath: hostSocketPath(options.home),
    secretPath: hostSecretPath(options.home),
    pause: options.pause,
    ensureRunning: async () => {
      await ensureHostJob({
        home: options.home,
        sourceRoot: options.sourceRoot,
        label,
        node: options.node,
        uid,
        userHome: options.userHome,
        run,
        pause: options.pause,
      });
    },
    isAlive: async () => {
      const state = await askHostJob(run, uid, label);
      return state.loaded && state.pid !== undefined;
    },
  });
}

/**
 * Ends every terminal without the service, with the base alone, so also on a host of another protocol number. Says
 * whether all of them ended; their exits then wait in the host for the next service.
 */
export async function endAllOnHost(
  { socketPath, secretPath }: { socketPath: string; secretPath: string },
  timeoutMs = 5_000,
): Promise<{ ended: boolean; exits: number }> {
  const { channel } = await connectChannel({
    socketPath,
    secret: readSecret(secretPath),
    kinds: BASE_KIND_MODES,
    baseKinds: BASE_KIND_MODES,
  });
  try {
    let answer: ((terminals: JoinedTerminal[]) => void) | undefined;
    let closed = false;
    channel.listen(
      ({ kind, json }) => kind === BASE_KINDS.listed && answer?.(parseJoinedTerminals(json?.terminals)),
      () => (closed = true),
    );
    channel.sendJson(BASE_KINDS.endAll, {});
    const end = Date.now() + timeoutMs;
    while (!closed && Date.now() < end) {
      const listed = new Promise<JoinedTerminal[]>((done) => (answer = done));
      channel.sendJson(BASE_KINDS.list, {});
      const terminals = await Promise.race([listed, wait(1_000, undefined, { ref: false })]);
      if (terminals && !terminals.some((t) => t.open)) return { ended: true, exits: terminals.length };
      await wait(100);
    }
    return { ended: false, exits: 0 };
  } finally {
    channel.destroy();
  }
}
