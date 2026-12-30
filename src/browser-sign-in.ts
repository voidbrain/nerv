// F-130-T59 (docs/decisions/browser-sign-in.md): a browser stays signed in for 30 days, renewed when it is used. Its
// credential has two halves: a cookie no script can read, which the browser also gives to other ports of this host, and
// a part only NERV's own pages can read (src/browser-half.ts), replaced at every renewal. Together they are worth one
// thing: the next 12-hour dashboard session.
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
const PAGE = /^[a-f0-9]{72}$/;
const NEXT = /^[a-f0-9]{40}$/;
/** The page's half: what stays of it, for the credential of the book, then what each renewal replaces. */
const STAYS = 32;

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

type Shared = Pick<RouteContext, 'req' | 'res' | 'browsers' | 'sessions' | 'options'>;
type Shown = { id: string; how: 'turned' | 'same' };

/**
 * The sign-in this browser shows with both halves, and its 30 days start again; undefined when it has none. With `next`
 * the page's half is replaced. One that was replaced before ends the sign-in.
 */
function shown(c: Shared, page: string, next?: string): Shown | 'old' | 'wrong' | undefined {
  const cookie = cookieHalf(c.req);
  if (!HALF.test(cookie) || !PAGE.test(page)) return undefined;
  const credential = cookie + page.slice(0, STAYS);
  const id = c.browsers.idOf(credential);
  const how = c.browsers.turn(credential, page.slice(STAYS), next);
  if (!id || !how) return undefined;
  if (how === 'wrong') return how;
  if (how === 'old') {
    const name = c.browsers.list().find((b) => b.id === id)?.name ?? '';
    endBrowser(c, id);
    setCookie(c.req, c.res, '');
    c.options.onOldSignIn?.(name);
    return how;
  }
  // The half before was taken: whoever holds the one it replaced has to renew at once, and is found out.
  if (how === 'back') c.sessions.endOf(id);
  c.browsers.use(credential);
  setCookie(c.req, c.res, cookie);
  return { id, how: how === 'same' ? how : 'turned' };
}

/** Another sign-in with the same browser name, for the owner to look at. */
type Other = Pick<DeviceInfo, 'id' | 'name' | 'address' | 'created'>;
type Opened = { id: string; page?: string; turned?: boolean; others?: Other[] };

/** Signs this browser in: the sign-in it has already, or a new one, in the place of the one unused the longest. */
function remember(c: Shared, page: string): Opened | undefined {
  const known = shown(c, page);
  if (typeof known === 'object') return { id: known.id };
  // The sign-in this browser had and lost the page's half of.
  const lost = c.browsers.idOfCookie(cookieHalf(c.req));
  if (lost) endBrowser(c, lost);
  if (c.browsers.full()) endBrowser(c, c.browsers.list().sort((a, b) => a.lastUse - b.lastUse)[0]!.id);
  const part = '00000000' + randomBytes(16).toString('hex');
  const name = browserName(c.req.headers['user-agent']);
  // What this browser had before is gone by now, so the ones left are other sign-ins. The last used one comes first.
  const others = c.browsers
    .list()
    .filter((b) => b.name === name)
    .sort((a, b) => b.lastUse - a.lastUse)
    .map(({ id, address, created }) => ({ id, name, address, created }));
  const made = c.browsers.pair(name, part, c.req.headers.host);
  if (!made) return undefined;
  setCookie(c.req, c.res, made.credential.slice(0, 32));
  return { id: made.id, page: made.credential.slice(32) + part, ...(others.length && { others }) };
}

/** Ends a browser's sign-in with every session it opened. */
export function endBrowser({ browsers, sessions }: Pick<RouteContext, 'browsers' | 'sessions'>, id: string): boolean {
  const ended = browsers.revoke(id);
  sessions.endOf(id);
  return ended;
}

const PAGES_ONLY = { error: 'Only a page of this address can ask this.' };

/** Answers with a new dashboard session, of a signed-in browser or of none. */
function openSession(
  { sessions, sessionTtl, reply }: Pick<RouteContext, 'sessions' | 'sessionTtl' | 'reply'>,
  browser?: Opened,
  status = 200,
): void {
  const token = randomBytes(32).toString('hex');
  sessions.add(token, Date.now() + sessionTtl, MAX_SESSIONS, browser?.id);
  const { id: _, ...more } = browser ?? { id: '' };
  reply(status, { token, expiresInMs: sessionTtl, ...more });
}

/** The two requests that need no sign-in yet: a login code, and a browser that is signed in, each for a session. */
export async function handleSignIn(
  c: Shared & Pick<RouteContext, 'path' | 'reply' | 'body' | 'pairing' | 'loginCodes' | 'dropExpired' | 'sessionTtl'>,
): Promise<boolean> {
  const { req, res, path, reply, pairing, loginCodes } = c;
  if (c.options.native || req.method !== 'POST') return false;
  if (path !== '/api/session/exchange' && path !== '/api/session/resume') return false;
  try {
    const { code, page, next, ...more } = await c.body(req, 1024);
    c.dropExpired();
    if (Object.keys(more).length || (page !== undefined && typeof page !== 'string')) throw new Error('Invalid.');
    if (path === '/api/session/exchange' && next !== undefined) throw new Error('Invalid.');
    if (path === '/api/session/exchange') {
      // The browser half of `open`: a valid code is swapped once for a session, never for the admin token.
      if (typeof code !== 'string' || !loginCodes.has(code)) {
        reply(401, { error: 'Login code invalid, used or expired: run open again.' });
        return true;
      }
      loginCodes.delete(code);
      openSession(c, page !== undefined && fromOwnPage(req) ? remember(c, page) : undefined);
      return true;
    }
    if (code !== undefined || page === undefined || typeof next !== 'string' || !NEXT.test(next))
      throw new Error('Invalid.');
    if (!fromOwnPage(req)) {
      c.options.onAttack?.(`${req.method} ${path} from ${(req.headers.origin ?? 'no page').slice(0, 60)}`);
      reply(403, PAGES_ONLY);
      return true;
    }
    const known = shown(c, page, next);
    if (known === 'wrong') throw new Error('Invalid.');
    if (known === 'old') {
      reply(401, { error: 'An outdated sign-in of this browser came back, so it was ended.', old: true });
      return true;
    }
    if (known) {
      openSession(c, { id: known.id, turned: known.how === 'turned' });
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

/**
 * With the admin token pasted in a page: the browser is signed in. With a session: Sign out, for the whole browser, and
 * the word that it keeps its new half.
 */
export async function handleBrowserRoutes(c: RouteContext): Promise<boolean> {
  const { req, res, path, reply, root, bearer, sessions } = c;
  if (c.options.native || req.method !== 'POST') return false;
  if (!['/api/session/remember', '/api/session/end', '/api/session/kept'].includes(path)) return false;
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
    // Never a session: 12 hours do not become 30 days.
    if (!root) reply(403, { error: 'Only a login code or the admin token signs a browser in.' });
    else {
      const made = remember(c, page);
      // An ordinary session with it: the page drops the admin token.
      if (made) openSession(c, made, 201);
      else reply(500, { error: 'Not signed in.' });
    }
  } else if (path === '/api/session/kept') {
    const cookie = cookieHalf(req);
    if (HALF.test(cookie) && PAGE.test(page)) c.browsers.keep(cookie + page.slice(0, STAYS), page.slice(STAYS));
    reply(200, {});
  } else {
    // The sign-in of this tab, and the one the browser holds now: they differ after a new sign-in in another tab.
    const held = shown(c, page);
    for (const id of new Set([sessions.browserOf(bearer), typeof held === 'object' ? held.id : undefined]))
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
