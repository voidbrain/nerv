import { dropModel } from './model-file.ts';
import { MAX_MODEL_BYTES } from './model-view.ts';
import type { RouteContext } from './server-route-context.ts';

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
/** Longer than the printer may take to answer (printer.status, src/executors.ts). */
const PRINTER_MS = 55_000;

/** F-121-T12, F-121-T13: the Print window's own two calls; the print itself is asked in the chat. */
export async function handlePrintRoutes(c: RouteContext): Promise<boolean> {
  const { options, req, res, path, reply, body, ownSignIn } = c;
  const what = `${req.method} ${path}`;
  if (options.native || (what !== 'POST /api/prints/drop' && what !== 'GET /api/prints/choices')) return false;
  const { origin, host } = req.headers;
  // A page of another origin never holds a sign-in; one that did would still be refused.
  const own = () => ownSignIn() && (!origin || (URL.canParse(origin) && new URL(origin).host === host));
  const refused = () => reply(403, { error: 'Only the owner’s own page prints from here.' });
  if (!own()) refused();
  else if (what === 'GET /api/prints/choices') {
    req.setTimeout(PRINTER_MS);
    res.once('finish', () => req.socket.setTimeout(15000));
    reply(200, (await options.printChoices?.()) ?? { printer: 'none', materials: [], spools: [] });
  } else if (!options.printHome) reply(503, { error: 'This base has no print library.' });
  else {
    const value = await body(req, Math.ceil(MAX_MODEL_BYTES / 3) * 4 + 4096);
    const { name, data } = value;
    if (
      Object.keys(value).some((k) => k !== 'name' && k !== 'data') ||
      typeof name !== 'string' ||
      name.length > 255 ||
      typeof data !== 'string' ||
      !BASE64.test(data)
    )
      throw new Error('Send the name and the bytes (base64) of one file.');
    // Signed out while the file was on its way.
    if (!own()) refused();
    else {
      const answer = await dropModel(options.printHome, name, data);
      reply('code' in answer ? 422 : 200, answer);
    }
  }
  return true;
}
