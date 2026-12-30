// F-130-T59 (docs/decisions/browser-sign-in.md): a browser stays signed in for 30 days, renewed when it is used. Its
// credential has two halves: a cookie no script can read, which the browser also gives to other ports of this host, and
// a part only NERV's own pages can read. Together they are worth one thing: the next 12-hour dashboard session.
import { randomBytes } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { DeviceBook, type DeviceInfo } from './device-book.ts';
import { ownOrigin } from './host-check.ts';
import type { RouteContext } from './server-route-context.ts';

export const BROWSER_IDLE_MS = 30 * 24 * 3600_000;
export const MAX_BROWSERS = 20;
/** A dashboard is open in many tabs, and each has a session of its own. */
export const MAX_SESSIONS = 64;
const HALF = /^[a-f0-9]{32}$/;

/** The name in the list: the browser and the kind of computer, never anything personal. */
export function browserName(userAgent = ''): string {
  const has = (word: string) => userAgent.includes(word);
  const app = has('Edg')
    ? 'Edge'
    : has('Firefox') || has('FxiOS')
      ? 'Firefox'
      : has('Chrome') || has('CriOS')
        ? 'Chrome'
        : has('Safari')
          ? 'Safari'
          : 'Browser';
  const on = ['iPhone', 'iPad', 'Android', 'Windows', 'Macintosh', 'Linux'].find(has);
  return on ? `${app} · ${on === 'Macintosh' ? 'Mac' : on}` : app;
}

/** A page of this very address asks: no other site, and no other port of this host. */
const fromOwnPage = ({ headers }: IncomingMessage): boolean =>
  ownOrigin(headers.host, headers.origin) && (headers['sec-fetch-site'] ?? 'same-origin') === 'same-origin';

/** With the port in its name, since the browser keeps one set of cookies for all ports of a host. */
const cookieName = (req: IncomingMessage) => `nerv_browser_${req.socket.localPort}`;

function cookieHalf(req: IncomingMessage): string {
  const start = cookieName(req) + '=';
  const pair = (req.headers.cookie ?? '').split('; ').find((c) => c.startsWith(start));
  return pair?.slice(start.length) ?? '';
}

function setCookie(req: IncomingMessage, res: RouteContext['res'], half: string): void {
  const secure = req.headers.origin?.startsWith('https:') ? '; Secure' : '';
  const age = half ? BROWSER_IDLE_MS / 1000 : 0;
  res.setHeader(
    'Set-Cookie',
    `${cookieName(req)}=${half}; Path=/api/session/; Max-Age=${age}; HttpOnly; SameSite=Strict${secure}`,
  );
}

export const browserBook = (token: () => string, file?: string, now?: () => number): DeviceBook =>
  new DeviceBook(token, file, { idleMs: BROWSER_IDLE_MS, max: MAX_BROWSERS, now, label: 'Signed-in browsers' });

type Shared = Pick<RouteContext, 'req' | 'res' | 'browsers'>;

/** The sign-in this browser shows with both halves, and its 30 days start again; undefined when it has none. */
function used({ req, res, browsers }: Shared, page: string): string | undefined {
  const cookie = cookieHalf(req);
  if (!HALF.test(cookie) || !HALF.test(page) || !browsers.use(cookie + page)) return undefined;
  setCookie(req, res, cookie);
  return browsers.idOf(cookie + page);
}

/** Signs this browser in: the sign-in it has already, or a new one, in the place of the one unused the longest. */
function remember(c: Shared & Pick<RouteContext, 'sessions'>, page: string): { id: string; page: string } | undefined {
  const known = used(c, page);
  if (known) return { id: known, page };
  if (c.browsers.full()) endBrowser(c, c.browsers.list().sort((a, b) => a.lastUse - b.lastUse)[0]!.id);
  const made = c.browsers.pair(browserName(c.req.headers['user-agent']));
  if (!made) return undefined;
  setCookie(c.req, c.res, made.credential.slice(0, 32));
  return { id: made.id, page: made.credential.slice(32) };
}

/** Ends a browser's sign-in with every session it opened. */
export function endBrowser({ browsers, sessions }: Pick<RouteContext, 'browsers' | 'sessions'>, id: string): boolean {
  const ended = browsers.revoke(id);
  sessions.endOf(id);
  return ended;
}

const PAGES_ONLY = { error: 'Only a page of this address can ask this.' };

/** The two requests that need no sign-in yet: a login code, and a browser that is signed in, each for a session. */
export async function handleSignIn(
  c: Shared &
    Pick<
      RouteContext,
      'options' | 'path' | 'reply' | 'body' | 'sessions' | 'pairing' | 'loginCodes' | 'dropExpired' | 'sessionTtl'
    >,
): Promise<boolean> {
  const { req, res, path, reply, sessions, pairing, loginCodes } = c;
  if (c.options.native || req.method !== 'POST') return false;
  if (path !== '/api/session/exchange' && path !== '/api/session/resume') return false;
  const open = (browser?: { id: string; page: string }) => {
    const token = randomBytes(32).toString('hex');
    sessions.add(token, Date.now() + c.sessionTtl, MAX_SESSIONS, browser?.id);
    reply(200, { token, expiresInMs: c.sessionTtl, ...(browser && { page: browser.page }) });
  };
  try {
    const { code, page, ...more } = await c.body(req, 1024);
    c.dropExpired();
    if (Object.keys(more).length || (page !== undefined && typeof page !== 'string')) throw new Error('Invalid.');
    if (path === '/api/session/exchange') {
      // The browser half of `open`: a valid code is swapped once for a session, never for the admin token.
      if (typeof code !== 'string' || !loginCodes.has(code)) {
        reply(401, { error: 'Login code invalid, used or expired: run open again.' });
        return true;
      }
      loginCodes.delete(code);
      open(page !== undefined && fromOwnPage(req) ? remember(c, page) : undefined);
      return true;
    }
    if (code !== undefined || page === undefined) throw new Error('Invalid.');
    if (!fromOwnPage(req)) {
      c.options.onAttack?.(`${req.method} ${path} from ${(req.headers.origin ?? 'no page').slice(0, 60)}`);
      reply(403, PAGES_ONLY);
      return true;
    }
    const id = used(c, page);
    if (id) {
      open({ id, page });
      return true;
    }
    // A right credential is never held up; a wrong one counts with the wrong pairing codes.
    const wait = pairing.failed(req.socket.remoteAddress ?? '');
    if (wait) res.setHeader('Retry-After', String(Math.ceil(wait / 1000)));
    reply(wait ? 429 : 401, { error: 'This browser is not signed in.' });
  } catch {
    reply(400, { error: 'Invalid request.' });
  }
  return true;
}

/** With the admin token pasted in a page: the browser is signed in. With a session: Sign out, for the whole browser. */
export async function handleBrowserRoutes(c: RouteContext): Promise<boolean> {
  const { req, res, path, reply, root, bearer, sessions } = c;
  if (c.options.native || req.method !== 'POST') return false;
  if (path !== '/api/session/remember' && path !== '/api/session/end') return false;
  if (!fromOwnPage(req)) {
    reply(403, PAGES_ONLY);
    return true;
  }
  let page: unknown;
  try {
    ({ page } = await c.body(req, 1024));
  } catch {
    page = undefined;
  }
  if (typeof page !== 'string') reply(400, { error: 'Invalid request.' });
  else if (path === '/api/session/remember') {
    // Never a session: one that was stolen would last 30 days instead of 12 hours.
    if (!root) reply(403, { error: 'Only a login code or the admin token signs a browser in.' });
    else {
      const made = remember(c, page);
      reply(made ? 201 : 500, made ? { page: made.page } : { error: 'Not signed in.' });
    }
  } else {
    const id = sessions.browserOf(bearer) ?? used(c, page);
    if (id) endBrowser(c, id);
    sessions.end(bearer);
    setCookie(req, res, '');
    reply(200, { ended: true });
  }
  return true;
}

/** The signed-in browsers for the owner's list, with the one that asks marked. */
export const listBrowsers = ({
  browsers,
  sessions,
  bearer,
}: Pick<RouteContext, 'browsers' | 'sessions' | 'bearer'>): (DeviceInfo & { current: boolean })[] => {
  const self = sessions.browserOf(bearer);
  return browsers.list().map((b) => ({ ...b, current: b.id === self }));
};
