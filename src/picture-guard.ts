import { PictureRefusedError } from './model.ts';

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);
/** Ollama also lists models that run on another computer, and passes the call on: their tag ends in "cloud". */
export const runsElsewhere = (model: string): boolean => /[:-]cloud$/i.test(model);

/**
 * The last check before a request is written: a call that carries a picture goes only to Ollama's own API on this
 * computer (`here`: its address and model). Every other adapter calls this without `here`, so it always refuses.
 */
export function keepPictureHere(
  ask: { picture?: string },
  label: string,
  here?: { baseUrl: string; model: string },
): void {
  if (ask.picture === undefined) return;
  if (!here) throw new PictureRefusedError(`${label} refused: a picture is read only by a model on this computer.`);
  if (!LOOPBACK.has(new URL(here.baseUrl).hostname) || runsElsewhere(here.model))
    throw new PictureRefusedError(`${label} refused: ${here.model} does not run on this computer.`);
}
