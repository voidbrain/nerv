import type { IncomingMessage } from 'node:http';
import type { AppsPlace } from './apps.ts';
import { appRows, type Probes } from './apps-state.ts';

export type AppsApi = (req: IncomingMessage, url: URL) => Promise<{ status: number; body: unknown }>;

/**
 * F-265-T03: `/api/apps`, for the signed-in owner only (src/server.ts checks that first). It lists; registering is
 * `nerv apps add` in a terminal and has no route here.
 */
export const appsApi =
  (place: AppsPlace, probes?: Probes, platform?: NodeJS.Platform): AppsApi =>
  async (req, url) => {
    if (url.pathname !== '/api/apps') return { status: 404, body: { error: 'Not found.' } };
    if (req.method !== 'GET') return { status: 405, body: { error: 'Use GET.' } };
    if (url.search) return { status: 400, body: { error: 'Unknown apps query.' } };
    try {
      return { status: 200, body: await appRows(place, probes, platform) };
    } catch (e) {
      return { status: 500, body: { error: e instanceof Error ? e.message : 'NERV cannot list the apps.' } };
    }
  };
