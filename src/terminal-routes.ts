/** F-174-T02: the HTTP and WebSocket doors of the terminals (docs/decisions/web-terminals.md, section 3). */
import type { IncomingMessage, Server } from 'node:http';
import { WebSocketServer } from 'ws';
import { isLoopbackHost } from './apps-view.ts';
import { servesHost, type HostNames } from './host-check.ts';
import { MAX_FRAME, TerminalRefused, type Terminals } from './terminals.ts';

/** 32 KB of code, each sign of it escaped. */
const MAX_SELECTION = 256 * 1024;

export const TERMINAL_PATH = '/terminal';
const SIGN_IN = 'Terminals open only from the dashboard, signed in on this base.';

/** What a proxy adds, `tailscale serve` included: through one every client comes from 127.0.0.1. */
const PASSED_ON = /^(x-forwarded-.*|x-real-ip|forwarded|via|tailscale-.*)$/;

/**
 * F-174-T73: whether a page on this very Mac asks: straight over the loopback address, under a loopback name, and from
 * this base's own page. A read may come without an origin, since a browser sends none with it.
 */
export function onThisMac(req: IncomingMessage): boolean {
  const { host = '', origin } = req.headers;
  if (!/^(::ffff:)?127\.0\.0\.1$|^::1$/.test(req.socket.remoteAddress ?? '')) return false;
  if (Object.keys(req.headers).some((name) => PASSED_ON.test(name))) return false;
  if (!isLoopbackHost(host.replace(/:\d{1,5}$/, ''))) return false;
  return origin === undefined ? req.method === 'GET' : origin === `http://${host}` || origin === `https://${host}`;
}

/**
 * `who` is the owner's sign-in that asked: a dashboard session or a paired device, which may type too (owner
 * 2026-12-22, F-174-T28). The admin token, which programs hold, is none and is refused. It is asked again once the
 * request has fully arrived: a device removed meanwhile opens and keeps nothing (F-174-T13).
 */
export async function handleTerminalRoute(
  terminals: Terminals,
  req: IncomingMessage,
  path: string,
  signIn: () => { bearer: string; device: string; deviceId: string } | undefined,
  readBody: (req: IncomingMessage, limit?: number) => Promise<Record<string, unknown>>,
  reply: (status: number, value: unknown) => void,
): Promise<void> {
  // After a restart the terminals are those of the host: no answer before it was joined, for 3 seconds at most.
  if (signIn()) await terminals.ready();
  const who = signIn();
  if (!who) {
    reply(403, { error: SIGN_IN });
    return;
  }
  // A paired device may hold the same Mac, but it is no sign-in of the owner there.
  const here = who.deviceId === 'dashboard' && onThisMac(req);
  // Asked again after the yes at the Mac, which takes up to a minute.
  const page = here ? { session: who.bearer, still: () => !!signIn() && !req.socket.destroyed } : undefined;
  const input = async (limit?: number) => {
    const value = await readBody(req, limit);
    if (!signIn()) throw new TerminalRefused(403, SIGN_IN);
    return value;
  };
  const one = /^\/api\/terminals\/([a-f0-9-]{36}|[a-z]{1,10})(\/ticket|\/drop|\/confirm|\/talk|\/selection)?$/.exec(
    path,
  );
  try {
    if (path === '/api/terminals' && req.method === 'GET') reply(200, await terminals.list(here));
    else if (path === '/api/terminals' && req.method === 'POST')
      reply(201, await terminals.open(await input(), who.device, page));
    else if (path === '/api/terminals/question' && req.method === 'POST')
      reply(200, terminals.question(await input(), page));
    else if (path === '/api/terminals/layout' && req.method === 'GET') {
      const asked = new URL(req.url!, 'http://base').searchParams;
      const [screens, window] = [asked.get('screens')?.slice(0, 40), asked.get('window')?.slice(0, 40)];
      const of = { ...(screens && { screens }), ...(window && { window }), ...(asked.has('exact') && { exact: true }) };
      reply(200, await terminals.layout(who.deviceId, of));
    } else if (path === '/api/terminals/layout' && req.method === 'PUT') {
      await terminals.saveLayout(who.deviceId, await input());
      reply(200, { ok: true });
    } else if (one?.[2] === '/drop' && req.method === 'POST')
      reply(200, await terminals.dropped(one[1]!, await input(), here));
    else if (one?.[2] === '/confirm' && req.method === 'POST')
      reply(200, await terminals.confirm(one[1]!, await input(), page));
    else if (one?.[2] === '/talk' && req.method === 'POST') {
      await terminals.talk.press(one[1]!, await input(), who.device);
      reply(200, { ok: true });
    } else if (one?.[2] === '/selection' && req.method === 'POST') {
      await terminals.select(one[1]!, await input(MAX_SELECTION), who.device, here);
      reply(200, { ok: true });
    } else if (one?.[2] === '/ticket' && req.method === 'POST') {
      const hasBody = Number(req.headers['content-length'] ?? 0) > 0 || Boolean(req.headers['transfer-encoding']);
      const { key, drawn } = hasBody ? await input() : {};
      if (drawn !== undefined && typeof drawn !== 'boolean') throw new TerminalRefused(400, 'drawn must be a boolean.');
      reply(200, terminals.ticket(one[1]!, who.bearer, here, key, drawn === true));
    } else if (one && !one[2] && req.method === 'DELETE') {
      terminals.close(one[1]!);
      reply(200, { ok: true });
    } else reply(404, { error: 'Unknown operation.' });
  } catch (e) {
    if (!(e instanceof TerminalRefused)) throw e;
    reply(e.status, { error: e.message });
  }
}

/** Whether the page that asks is this base's own: its origin names the very host it asked, and this base serves it. */
async function ownPage(req: IncomingMessage, hostNames: HostNames | undefined): Promise<boolean> {
  const { host, origin } = req.headers;
  if (!host || !origin || (origin !== `http://${host}` && origin !== `https://${host}`)) return false;
  return servesHost(host, []) || (hostNames !== undefined && servesHost(host, await hostNames()));
}

/** Joins `GET /terminal?ticket=…` to its terminal; anything else gets a 401 before the socket opens. */
export function attachTerminalSocket(
  server: Server,
  terminals: Terminals,
  options: { signedIn: (bearer: string) => boolean; hostNames?: HostNames; onAttack?: (detail: string) => void },
): WebSocketServer {
  const ws = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME, perMessageDeflate: false });
  server.on('upgrade', (req, socket, head) => {
    if (!isTerminalUpgrade(req)) return;
    socket.on('error', () => socket.destroy());
    const refuse = () => socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n', () => socket.destroy());
    void (async () => {
      if (!(await ownPage(req, options.hostNames))) {
        options.onAttack?.(`${TERMINAL_PATH} from ${(req.headers.origin ?? 'no page').slice(0, 60)}`);
        refuse();
        return;
      }
      const ticket = /^\/terminal\?ticket=([A-Za-z0-9_-]{43})$/.exec(req.url ?? '')?.[1];
      const taken = ticket ? terminals.take(ticket, onThisMac(req)) : undefined;
      if (!taken || !options.signedIn(taken.session)) {
        refuse();
        return;
      }
      ws.handleUpgrade(req, socket, head, (client) =>
        terminals.attach(taken.id, client, () => options.signedIn(taken.session), taken.drawn),
      );
    })().catch(refuse);
  });
  return ws;
}

export const isTerminalUpgrade = (req: IncomingMessage): boolean => req.url?.split('?')[0] === TERMINAL_PATH;
