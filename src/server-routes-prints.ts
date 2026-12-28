import { dropModel } from './model-file.ts';
import { MAX_MODEL_BYTES } from './model-view.ts';
import type { RouteContext } from './server-route-context.ts';

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

/** F-121-T12: a model the owner drops on the page, into the print library's misc folder. */
export async function handlePrintRoutes(c: RouteContext): Promise<boolean> {
  const { options, req, path, reply, body, ownSignIn } = c;
  if (path !== '/api/prints/drop' || req.method !== 'POST' || options.native || !options.printHome) return false;
  const refused = () => reply(403, { error: 'Only the owner’s own page takes a file to print.' });
  const { origin, host } = req.headers;
  // A page of another origin never holds a sign-in; one that did would still be refused.
  const own = () => ownSignIn() && (!origin || (URL.canParse(origin) && new URL(origin).host === host));
  if (!own()) {
    refused();
    return true;
  }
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
    if ('code' in answer) reply(422, answer);
    else reply(200, answer);
  }
  return true;
}
