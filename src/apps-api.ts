import type { IncomingMessage } from 'node:http';
import type { PanelLink } from './app-row.ts';
import type { AppRunner } from './apps-launchd.ts';

export type AppsApi = (req: IncomingMessage, url: URL) => Promise<{ status: number; body: unknown }>;

const MAX_BODY = 256;
/** Nothing or `{}`; for a stop also the owner's second yes, `{"anyway": true}`. Anything else is null. */
async function readYes(req: IncomingMessage, action: string): Promise<{ anyway: boolean } | null> {
  let text = '';
  for await (const chunk of req) {
    text += String(chunk);
    if (text.length > MAX_BODY) return null;
  }
  let v: unknown;
  try {
    v = JSON.parse(text || '{}');
  } catch {
    return null;
  }
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return null;
  if (!Object.keys(v).length) return { anyway: false };
  const yes = Object.keys(v).length === 1 && (v as { anyway?: unknown }).anyway === true;
  return yes && action === 'stop' ? { anyway: true } : null;
}

/**
 * F-265-T03/T04/T07: `/api/apps`, for the signed-in owner only (src/server.ts checks that first). It lists, starts, stops
 * and updates registered apps; registering is `nerv apps add` in a terminal and has no route here.
 */
export const appsApi =
  (runner: AppRunner, platform: NodeJS.Platform = process.platform, panels?: () => PanelLink[]): AppsApi =>
  async (req, url) => {
    const refuse = (status: number, error: string) => ({ status, body: { error } });
    const [, id, action] = /^\/api\/apps\/([a-z][a-z0-9]{1,19})\/(start|stop|update|back)$/.exec(url.pathname) ?? [];
    if (url.pathname !== '/api/apps' && !id) return refuse(404, 'Not found.');
    if (req.method !== (id ? 'POST' : 'GET')) return refuse(405, `Use ${id ? 'POST' : 'GET'}.`);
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
      return refuse(500, e instanceof Error ? e.message : 'NERV cannot read the apps.');
    }
  };
