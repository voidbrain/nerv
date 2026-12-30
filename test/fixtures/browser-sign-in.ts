// F-130-T59: what the tests of the browser sign-in share: a real NERV on a temporary folder, a stand-in browser that keeps
// the cookie and the page's half as Chrome would, and a tab with web/src/session.ts. Invented tokens only.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { makeServer } from '../../src/server.ts';
import { Store } from '../../src/store.ts';
import { Session, type SessionDeps } from '../../web/src/session.ts';

export const DAY = 24 * 3600_000;
export const ADMIN = 'a'.repeat(32);
export const CHROME = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/149.0 Safari/537.36';

const running: (() => Promise<void>)[] = [];
export function folder(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'nerv-browser-'));
  t.after(async () => {
    // Also when the test failed: a server left open would never let this file end.
    await Promise.all(running.splice(0).map((stop) => stop()));
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

export interface Nerv {
  url: string;
  port: number;
  attacks: string[];
  /** The owner was told that an outdated half came back, with the browser's name. */
  copies: string[];
  stop(): Promise<void>;
}
export async function nerv(dir: string, clock?: () => number, admin = ADMIN, port = 0): Promise<Nerv> {
  const store = new Store(join(dir, 'nerv.sqlite'));
  const attacks: string[] = [];
  const copies: string[] = [];
  const server = makeServer(store, admin, {
    sessionFile: join(dir, 'sessions.json'),
    deviceFile: join(dir, 'devices.json'),
    browserFile: join(dir, 'browsers.json'),
    onAttack: (what) => void attacks.push(what),
    onOldSignIn: (name) => void copies.push(name),
    clock,
  });
  await new Promise<void>((done) => server.listen(port, '127.0.0.1', done));
  const at = (server.address() as { port: number }).port;
  let stopped: Promise<void> | undefined;
  const stop = () =>
    (stopped ??= new Promise<void>((done) => {
      server.close(() => {
        store.close();
        done();
      });
      server.closeAllConnections();
    }));
  running.push(stop);
  return {
    url: `http://127.0.0.1:${at}`,
    port: at,
    attacks,
    copies,
    stop,
  };
}

export type Answer = { status: number; value: Record<string, unknown>; cookie: string | null };
/**
 * No connection is kept: the next NERV on the same port would get one of the last.
 * One browser: its cookie and the page's half. `ask` sends what a page of `origin` would.
 */
export class Browser {
  cookie = '';
  page = '';
  readonly at: Nerv;
  constructor(at: Nerv) {
    this.at = at;
  }
  async ask(path: string, body: unknown, more: Record<string, string> = {}): Promise<Answer> {
    const response = await fetch(this.at.url + '/api/session/' + path, {
      method: 'POST',
      headers: {
        connection: 'close',
        'content-type': 'application/json',
        'user-agent': CHROME,
        origin: this.at.url,
        ...(this.cookie && { cookie: this.cookie }),
        ...more,
      },
      body: JSON.stringify(body),
    });
    const cookie = response.headers.get('set-cookie');
    const value = (await response.json()) as Record<string, unknown>;
    if (cookie) this.cookie = cookie.split(';')[0]!;
    const next = (body as { next?: string }).next;
    if (typeof value.page === 'string') this.page = value.page;
    else if (value.turned === true) this.page = this.page.slice(0, 32) + next;
    return { status: response.status, value, cookie };
  }
  /** What a page names as its next part: one count further, and new random bits. */
  next = (page = this.page): string =>
    ((parseInt(page.slice(32, 40), 16) || 0) + 1).toString(16).padStart(8, '0') + randomBytes(16).toString('hex');
  resume = (more?: Record<string, string>) => this.ask('resume', { page: this.page, next: this.next() }, more);
  /** The same browser as it is now, for somebody who kept what it had. */
  copy(): Browser {
    return Object.assign(new Browser(this.at), { cookie: this.cookie, page: this.page });
  }
  /** `nerv open` in this browser: its 12-hour session. */
  async open(): Promise<string> {
    const { code } = (await (
      await fetch(this.at.url + '/api/session/codes', {
        method: 'POST',
        headers: { connection: 'close', authorization: 'Bearer ' + ADMIN },
      })
    ).json()) as { code: string };
    const answer = await this.ask('exchange', { code, page: this.page });
    assert.equal(answer.status, 200);
    return answer.value.token as string;
  }
}
export const api = async (at: Nerv, token: string, path = 'doctor', method = 'GET') => {
  const r = await fetch(`${at.url}/api/${path}`, {
    method,
    headers: { connection: 'close', authorization: 'Bearer ' + token },
  });
  return { status: r.status, value: (await r.json()) as Record<string, unknown> };
};
type Listed = { id: string; name: string; current: boolean };
export const listed = async (at: Nerv, token = ADMIN) => (await api(at, token, 'devices')).value.browsers as Listed[];

export function storage() {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  };
}
type Say = (path: string, body: Record<string, unknown>, bearer: string) => [number, unknown] | Error;
/** A tab of one browser: `shared` is what its tabs have in common. */
export function tab(shared: ReturnType<typeof storage>, say: Say, over: Partial<SessionDeps> = {}) {
  const asked: string[] = [];
  const own = storage();
  const session = new Session({
    fetch: async (input, init) => {
      const path = String(input).replace('/api/', '');
      asked.push(path);
      const bearer = (init?.headers as Record<string, string>)['Authorization']?.slice(7) ?? '';
      const said = say(path, init?.body ? JSON.parse(String(init.body)) : {}, bearer);
      if (said instanceof Error) throw said;
      return new Response(JSON.stringify(said[1]), { status: said[0] });
    },
    appStorage: () => shared,
    tabStorage: () => own,
    installed: false,
    userAgent: CHROME,
    pause: async () => {},
    ...over,
  });
  return { session, asked, own };
}
export const HALF = 'c'.repeat(32);

