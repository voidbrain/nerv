/**
 * F-239-T02: `GET /api/git-settings`, the questions about repositories' shared Git settings after a stop, and `POST` of
 * the owner's answer to one (src/git-settings.ts): his signed-in dashboard or a paired device only, never the admin
 * token, a program, a model or a queue.
 */
import type { RouteContext } from './server-route-context.ts';

export async function handleGitSettingsRoutes(c: RouteContext): Promise<boolean> {
  const { store, options, req, path, reply, body, ownSignIn } = c;
  if (options.native || path !== '/api/git-settings') return false;
  const refused = () => reply(403, { error: 'Answered on the signed-in dashboard or a paired phone only.' });
  if (!ownSignIn()) refused();
  else if (!store.gitSettings) reply(404, { error: 'Unknown operation.' });
  else if (req.method === 'GET') reply(200, { questions: await store.gitSettings.open() });
  else if (req.method !== 'POST') reply(405, { error: 'Method not allowed.' });
  else {
    const { repo, id, answer, ...more } = await body(req);
    const device = ownSignIn()?.device;
    if (!device) refused();
    else if (
      typeof repo !== 'string' ||
      typeof id !== 'string' ||
      ![repo, id].every((text) => text && text.length <= 64) ||
      (answer !== 'keep' && answer !== 'restore') ||
      Object.keys(more).length
    )
      reply(400, { error: 'An answer takes repo, id and answer (keep or restore).' });
    else {
      const outcome = await store.gitSettings.decide({ repo, id, answer, device });
      if (outcome === 'done') reply(200, { ok: true });
      else if (outcome === 'rules') reply(403, { error: 'Your rules refuse this answer.' });
      else reply(409, { error: 'The question has changed or is answered: look at it again.' });
    }
  }
  return true;
}
