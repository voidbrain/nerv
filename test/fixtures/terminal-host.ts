// F-174-T72: a terminal host in the test's own process with stand-in shells, and services that join it over its socket.
import type { TestContext } from 'node:test';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import { makeServer } from '../../src/server.ts';
import { Store } from '../../src/store.ts';
import { TERMINAL_PROTOCOL, connectChannel, readSecret } from '../../src/terminal-channel.ts';
import { createSocketHostLink } from '../../src/terminal-host-link.ts';
import { HOST_KIND_MODES, HOST_KINDS } from '../../src/terminal-host-server.ts';
import { hostSecretPath, hostSocketPath } from '../../src/terminal-launchd.ts';
import { recordTerminalClosed, recordTerminalOpen, recordTerminalUnknown } from '../../src/terminal-ledger.ts';
import type { NodePty, Pty } from '../../src/terminal-pty.ts';
import { Terminals } from '../../src/terminals.ts';
import { openStore } from './open-terminals.ts';
import { ownerSession } from './owner-session.ts';

export const until = async (ok: () => boolean | Promise<boolean>, what = 'condition') => {
  const end = Date.now() + 5_000;
  while (!(await ok())) {
    if (Date.now() > end) throw new Error(`Timed out: ${what}`);
    await new Promise((done) => setTimeout(done, 10));
  }
};

export class FakePty implements Pty {
  readonly ptsName: string;
  process = 'zsh';
  readonly written: Buffer[] = [];
  private onDataCb: (d: Buffer) => void = () => {};
  private onExitCb: (e: { exitCode: number; signal?: number }) => void = () => {};
  constructor(index: number) {
    this.ptsName = `/dev/ttys90${index}`;
  }
  onData(hear: (data: Buffer) => void): void {
    this.onDataCb = hear;
  }
  onExit(hear: (e: { exitCode: number; signal?: number }) => void): void {
    this.onExitCb = hear;
  }
  write(data: Buffer): void {
    this.written.push(Buffer.from(data));
  }
  resize(): void {}
  pause(): void {}
  resume(): void {}
  kill(): void {}
  emit(text: string | Buffer): void {
    this.onDataCb(Buffer.isBuffer(text) ? text : Buffer.from(text));
  }
  exit(exitCode: number, signal?: number): void {
    this.onExitCb({ exitCode, ...(signal !== undefined ? { signal } : {}) });
  }
}

export function fakeNodePty() {
  const spawned: { pty: FakePty; command: string[]; cwd: string }[] = [];
  const loadPty = async (): Promise<NodePty> => ({
    spawn: (_file, args, options) => {
      const pty = new FakePty(spawned.length);
      spawned.push({ pty, command: args, cwd: options.cwd });
      return pty;
    },
  });
  return { spawned, loadPty };
}

export function makeEnv(t: TestContext) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 's-')));
  const store = new Store(':memory:', undefined, { home });
  t.after(() => {
    store.close();
    rmSync(home, { recursive: true, force: true });
  });
  const socketPath = hostSocketPath(home);
  const secretPath = hostSecretPath(home);
  const makeTerminals = (
    hostOpts: {
      ensureRunning: () => Promise<void>;
      isAlive: () => Promise<boolean>;
      retryDelaysMs?: readonly number[];
      startTimeoutMs?: number;
    },
    extra: Partial<ConstructorParameters<typeof Terminals>[0]> = {},
  ) =>
    new Terminals({
      folders: () => [{ id: 'home', label: 'Home', path: home }],
      record: {
        open: async (x) => recordTerminalOpen(store.ledger, x),
        close: async (x) => recordTerminalClosed(store, x),
        unknown: async (x) => recordTerminalUnknown(store.ledger, x),
      },
      lasting: true,
      open: openStore(store.db),
      startHost: createSocketHostLink({ socketPath, secretPath, ...hostOpts }),
      guard: (cmd) => cmd,
      hasProgram: () => true,
      ...extra,
    });
  return { home, store, socketPath, secretPath, makeTerminals };
}


export const TOKEN = 't'.repeat(32);

/** NERV's server with these terminals, and the owner's page on it. */
export async function makePage(t: TestContext, store: Store, terminals: Terminals, deviceFile?: string) {
  const server = makeServer(store, TOKEN, { terminals, ...(deviceFile ? { deviceFile } : {}) });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  t.after(
    () =>
      new Promise<void>((done) => {
        server.close(() => done());
        server.closeAllConnections();
      }),
  );
  const session = await ownerSession(origin, TOKEN);
  const ask = (method: string, path: string, bearer = session) =>
    fetch(`${origin}/api/terminals${path}`, { method, headers: { authorization: `Bearer ${bearer}` } });
  /** Shows a terminal, and keeps what the page hears. */
  const show = async (id: string, bearer = session): Promise<string[]> => {
    const { ticket } = (await (await ask('POST', `/${id}/ticket`, bearer)).json()) as { ticket: string };
    const heard: string[] = [];
    const client = new WebSocket(`${origin.replace('http', 'ws')}/terminal?ticket=${ticket}`, { headers: { origin } });
    t.after(() => client.terminate());
    client.on('message', (d) => heard.push(String(d)));
    await until(() => heard.includes('{"live":true}'), 'the page shows the terminal');
    return heard;
  };
  /** Pairs a device; its credential. */
  const pair = async (name: string): Promise<string> => {
    const post = (path: string, headers: Record<string, string>, body = '{}') =>
      fetch(origin + path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body });
    const made = await post('/api/device/codes', { authorization: `Bearer ${session}` });
    const { code } = (await made.json()) as { code: string };
    return ((await (await post('/api/device/pair', {}, JSON.stringify({ code, name }))).json()) as { token: string })
      .token;
  };
  return { ask, show, pair };
}

/** The ends the ledger has, of every terminal. */
export const endsOf = (store: Store) =>
  (store.ledger.sorties(50) as { id: string }[]).flatMap((s) =>
    store.ledger
      .events(s.id)
      .filter((e) => e.kind === 'terminal.closed')
      .map((e) => e.payload as { exitCode: number | null; bytesIn: number | null; bytesOut: number | null }),
  );

/** Opens a terminal at the host without a service: one that NERV has no word of, or one of an older version. */
export async function openAtHost(
  place: { socketPath: string; secretPath: string },
  {
    id,
    cwd,
    note = '',
    protocol = TERMINAL_PROTOCOL,
    command = ['/bin/sh'],
    env = {},
  }: {
    id: string;
    cwd: string;
    note?: string;
    protocol?: number;
    command?: string[];
    env?: Record<string, string>;
  },
): Promise<void> {
  const { channel } = await connectChannel({
    socketPath: place.socketPath,
    secret: readSecret(place.secretPath),
    protocol,
    kinds: HOST_KIND_MODES,
  });
  await new Promise<void>((done) => {
    channel.listen(
      (frame) => frame.kind === HOST_KINDS.opened && done(),
      () => {},
    );
    // Only a client that joined hears of an opening.
    channel.sendJson(HOST_KINDS.join, {});
    channel.sendJson(HOST_KINDS.open, { id, cwd, command, env, cols: 80, rows: 24, note });
  });
  channel.destroy();
}
