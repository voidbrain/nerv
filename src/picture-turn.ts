import { createHash } from 'node:crypto';
import type { ChatStop } from './chat-options.ts';
import { openedFor, spearedReply } from './chat-options.ts';
import { ChatPictures } from './chat-pictures.ts';
import { cutText } from './chat-secrets.ts';
import { keptRoute, PICTURE_MOVED } from './chosen-route.ts';
import { ownerLanguage, readConfig } from './config.ts';
import type { SortieEvent } from './events.ts';
import { keptOf, repliedFrom, type AsksKept } from './kept-asks.ts';
import { NOT_SHOWN, showsPicture, withoutKept } from './kept-requests.ts';
import type { Lang } from './lang.ts';
import { requestLanguage, type Step, type Turn } from './misato.ts';
import { isMisatoRoute } from './misato-routes.ts';
import { forRole, type Ask, type Models, type Reply } from './model.ts';
import { detectOllama, ollamaUrlOf } from './model-setup.ts';
import { runsElsewhere } from './picture-guard.ts';
import { readPicture, type PictureReply } from './picture-route.ts';
import { pictureWords } from './picture-words.ts';
import type { Pilot } from './pilots.ts';
import type { ProcessClient } from './process-client.ts';
import type { ChatReply } from './runtime-api.ts';
import { plannedOn } from './subscription-config.ts';

/**
 * F-142-T03, F-142-T04: a question about a picture (docs/decisions/vision-in-chat.md). It has no tools: it ends with
 * an answer to the owner and starts nothing. It is never passed to another base, and the ledger keeps it as text from
 * outside that stays on this computer.
 */
export interface PictureTurnHost {
  readonly nervous: ProcessClient;
  readonly home?: string;
  readonly pictures?: ChatPictures;
  pilots?(): Pilot[];
  readonly brain?: ProcessClient;
  /** The brain's `misato.picture`. */
  askPicture?(params: { sortieId: string; picture: string; question: string; language: Lang }): Promise<unknown>;
}

export async function pictureTurn(
  host: PictureTurnHost,
  picture: string,
  message: string,
  conversation: string | undefined,
  stop?: ChatStop,
): Promise<ChatReply> {
  const language = requestLanguage(message, [], ownerLanguage(host.home));
  const words = pictureWords(language);
  const question = message.trim() || words.ask;
  const { nervous } = host;
  const sortieId = (await nervous.call('sorties.open', {
    ...{ title: cutText(question, 500), source: 'misato', kept: 'picture' },
  })) as string;
  const stopped = await openedFor(stop, sortieId, (params) => nervous.call('sorties.spear', params));
  if (stopped) return stopped;
  let status: 'done' | 'failed' = 'failed';
  let reply: string = words.failed;
  try {
    const kept = host.pictures?.read(picture);
    await nervous.call('context.intake', { sortieId, source: 'picture', trust: 'tainted' });
    await nervous.call('misato.note', {
      ...{ sortieId, kind: 'misato.request' },
      payload: {
        text: question,
        ...(conversation ? { conversation } : {}),
        route: 'local',
        kept: 'picture',
        picture: { id: picture, ...(kept ? { sha256: kept.sha256 } : {}) },
      },
    });
    const asked = kept && (await host.askPicture?.({ sortieId, picture, question, language }));
    const answer = asked as PictureReply | undefined;
    if (!kept) reply = words.gone;
    else if (answer) {
      reply = answer.text;
      if (!('refused' in answer)) {
        status = 'done';
        stop?.answered?.('local');
        if (answer.truncated) reply += ' …';
      }
    }
  } catch (e) {
    // Only what kind of error: its words could hold some of the picture's.
    console.error(`A picture could not be read: ${e instanceof Error ? e.name : 'unknown error'}.`);
  }
  const speared = await spearedReply(nervous, sortieId);
  if (speared) return speared;
  reply = cutText(reply, 4000);
  await nervous.call('sorties.finish', { sortieId, status, reply });
  return { sortieId, reply, steps: [], waiting: [] };
}

/** The brain's part: it reads the file itself, because a message between processes is too small for a picture. */
export async function readKeptPicture(
  home: string,
  params: Record<string, unknown>,
  models: Models,
  run: (ask: Ask, models: Models) => Promise<Reply>,
): Promise<PictureReply> {
  const { picture, question, language } = params as { picture: string; question: string; language: Lang };
  const kept = new ChatPictures(home).read(picture);
  if (!kept) return { text: pictureWords(language).gone, language, refused: 'gone' };
  return readPicture({ picture: kept.bytes, question, language }, models, run);
}

/** The model settings as one short text: whether the ones in use are the ones in the file. */
export const modelsPrint = (models: Models): string =>
  createHash('sha256').update(JSON.stringify(models)).digest('hex');

/** Whether each model that a request kept here may ask runs on this computer. What cannot be told counts as a no. */
export async function modelsHere(host: PictureTurnHost): Promise<boolean> {
  try {
    const models = host.home ? readConfig(host.home).models : {};
    // Settings that were changed and not loaded: what the brain asks is not what the file says.
    if (((await host.brain!.call('runtime.ping', {}, 2000)) as { loaded?: string }).loaded !== modelsPrint(models))
      return false;
    const roles = (['misato', 'consultant', 'casper'] as const).map((role) => forRole(models, role).local?.model);
    const pilots = (host.pilots?.() ?? []).map((p) => p.model || models.local?.model);
    const installed = await detectOllama(ollamaUrlOf(models));
    return [models.local?.model, ...roles, ...pilots].every((name) => {
      const found = installed.models.find((m) => m.name === name || m.name === `${name}:latest`);
      return !!found && !found.elsewhere && !runsElsewhere(found.name);
    });
  } catch {
    return false;
  }
}

type KeptRoute = { route: 'local'; kept: 'picture'; of: string[] };
const KEPT = { route: 'local', kept: 'picture' } as const;
const asking =
  (nervous: ProcessClient): AsksKept =>
  (ids, to) =>
    nervous.call('sorties.kept', { ids, ...(to ? { to } : {}) }) as Promise<string[]>;
/** The mark of a request that repeats what these say, when one of them has it. */
export async function keptBy(nervous: ProcessClient, ids: string[]): Promise<KeptRoute | undefined> {
  const of = await keptOf(asking(nervous), ids);
  return of.length ? { ...KEPT, of } : undefined;
}

/**
 * A step as the request may go on with it, and by which route. The store has marked a request that read one about a
 * picture: its planner here reads the words and stays here; any other gets the step without them.
 */
export async function pictureRead(
  host: PictureTurnHost,
  sortieId: string,
  step: Step,
  route: string | undefined,
): Promise<{ step: Step; route: string | undefined }> {
  const script = step.tool === 'script.plan' && step.result !== undefined;
  if (!showsPicture(step) && !(script && (await keptBy(host.nervous, [sortieId])))) return { step, route };
  const models = host.home ? readConfig(host.home).models : {};
  const planned = plannedOn(models, isMisatoRoute(route) ? { route } : {});
  if (planned.route !== 'cloud' && (await modelsHere(host))) return { step, route: 'local' };
  return { step: script ? { ...step, result: NOT_SHOWN } : withoutKept(step), route };
}

async function answeredThere(nervous: ProcessClient, turns: Turn[], conversation: string | undefined): Promise<Turn[]> {
  const to = /^(telegram|kaji):/.exec(conversation ?? '')?.[1];
  const pictures = turns.filter((t) => t.picture);
  if (!to || !pictures.length) return turns;
  const ids = pictures.flatMap((t) => t.source ?? []);
  const held = await keptOf(asking(nervous), ids, to === 'telegram' ? to : undefined);
  return turns.filter((t) => !t.picture || (t.source && !held.includes(t.source)));
}

/**
 * What a request may know of earlier pictures, by who plans it. A cloud route is not told of them at all, nor is anyone
 * here whose words go back to it, such as the judge of an action. A model here is told, when every model that may read
 * the request is here: then the whole request stays here, its answer included, because that may repeat what the picture
 * said. On Telegram and for another base, the turns whose answer was held back there are left out too: the owner did not
 * read them there, and each later answer would be held back as well.
 */
export async function withPictures(
  host: PictureTurnHost,
  all: Turn[],
  stop: ChatStop | undefined,
  conversation: string | undefined,
): Promise<{ context: Turn[]; kept?: KeptRoute }> {
  const context = await answeredThere(host.nervous, all, conversation);
  if (!context.some((t) => t.picture)) return { context };
  const models = host.home ? readConfig(host.home).models : {};
  const { route } = plannedOn(models, stop?.route ? { route: stop.route } : {});
  if (route === 'cloud' || !(await modelsHere(host))) return { context: context.filter((t) => !t.picture) };
  const of = context.flatMap((t) => (t.picture && t.source ? [t.source] : []));
  return { context, kept: { ...KEPT, of } };
}

/**
 * `picture`: the answer can hold what a picture said, as the record of its request has it. Whoever shows it keeps it on
 * this computer. When the record cannot be read it counts as marked.
 */
export async function pictureMarked(nervous: ProcessClient, reply: ChatReply): Promise<ChatReply & { picture?: true }> {
  return (await keptBy(nervous, repliedFrom(reply))) ? { ...reply, picture: true } : reply;
}

/** The route of a request that goes on after a wait: one that knows a picture goes on only with the models here. */
export async function routeAfterWait(host: PictureTurnHost, events: SortieEvent[]): Promise<string | undefined> {
  const read = events.some((e) => e.kind === 'misato.step' && showsPicture(e.payload.step));
  if (!read && !events.some((e) => e.kind === 'misato.request' && e.payload.kept)) return keptRoute(events);
  return (await modelsHere(host)) ? 'local' : PICTURE_MOVED;
}
