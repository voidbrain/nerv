import type { IncomingMessage } from 'node:http';
import type { PanelLink } from './app-row.ts';
import type { AppRunner } from './apps-launchd.ts';
import type { AppRegister } from './apps-register.ts';
import { TerminalRefused } from './terminal-refused.ts';
import type { AskingPage } from './terminal-unguarded.ts';

/** `page`: the owner's sign-in in a page on this Mac itself; absent for any other. */
export type AppsApi = (req: IncomingMessage, url: URL, page?: AskingPage) => Promise<{ status: number; body: unknown }>;

const MAX_BODY = 256;
async function readBody(req: IncomingMessage): Promise<Record<string, unknown> | null> {
  let text = '';
  for await (const chunk of req) {
    text += String(chunk);
    if (text.length > MAX_BODY) return null;
  }
  try {
    const v: unknown = JSON.parse(text || '{}');
    return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
/** Nothing or `{}`; for a stop also the owner's second yes, `{"anyway": true}`. Anything else is null. */
async function readYes(req: IncomingMessage, action: string): Promise<{ anyway: boolean } | null> {
  const v = await readBody(req);
  if (!v) return null;
  if (!Object.keys(v).length) return { anyway: false };
  const yes = Object.keys(v).length === 1 && v.anyway === true;
  return yes && action === 'stop' ? { anyway: true } : null;
}

/**
 * F-265-T03/T04/T07: `/api/apps`, for the signed-in owner only (src/server.ts checks that first). It lists, starts, stops
 * and updates registered apps. A new app is registered with `nerv apps add` in a terminal and has no route here; one that
 * changed is registered again after the yes of the person at this Mac (B-665-T01).
 */
export const appsApi =
  (
    runner: AppRunner,
    platform: NodeJS.Platform = process.platform,
    panels?: () => PanelLink[],
    register?: AppRegister,
  ): AppsApi =>
  async (req, url, page) => {
    const refuse = (status: number, error: string) => ({ status, body: { error } });
    const [, id, action] =
      /^\/api\/apps\/([a-z][a-z0-9]{1,19})\/(start|stop|update|back|register)$/.exec(url.pathname) ?? [];
    if (url.pathname !== '/api/apps' && !id) return refuse(404, 'Not found.');
    const reads = !id || (action === 'register' && req.method === 'GET');
    if (req.method !== (reads ? 'GET' : 'POST')) return refuse(405, `Use ${id ? 'POST' : 'GET'}.`);
    if (url.search) return refuse(400, 'Unknown apps query.');
    try {
      if (!id || !action) {
        return {
          status: 200,
          body: {
            ...(await runner.rows(platform)),
            local: `http://127.0.0.1:${req.socket.localPort}`,
            ...(panels ? { panels: panels() } : {}),
          },
        };
      }
      if (platform !== 'darwin') return refuse(409, 'Apps on this machine need a Mac.');
      if (action === 'register') {
        if (!register) return refuse(503, 'This base cannot register apps from a page.');
        if (reads) return { status: 200, body: { change: await register.look(id, page) } };
        const { seen, question, ...rest } = (await readBody(req)) ?? { rest: true };
        if (Object.keys(rest).length) return refuse(400, 'Send what the page showed, and the question.');
        if (question === undefined) return { status: 200, body: await register.question(id, seen, page) };
        return { status: 200, body: { app: await register.register(id, seen, question, page) } };
      }
      const yes = await readYes(req, action);
      if (!yes) return refuse(400, 'Send {}, or {"anyway": true} to stop a busy app.');
      const { status, row, error } =
        action === 'start'
          ? await runner.start(id)
          : action === 'stop'
            ? await runner.stop(id, { by: 'tap', ...yes })
            : await runner.update(id, action as 'update' | 'back');
      return { status, body: { ...(row ? { app: row } : {}), ...(error ? { error } : {}) } };
    } catch (e) {
      if (e instanceof TerminalRefused) return refuse(e.status, e.message);
      return refuse(500, e instanceof Error ? e.message : 'NERV cannot read the apps.');
    }
  };
