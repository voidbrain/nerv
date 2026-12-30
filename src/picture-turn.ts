import type { ChatStop } from './chat-options.ts';
import { openedFor, spearedReply } from './chat-options.ts';
import { ChatPictures } from './chat-pictures.ts';
import { cutText } from './chat-secrets.ts';
import { ownerLanguage, readConfig } from './config.ts';
import type { Lang } from './lang.ts';
import { requestLanguage, type Turn } from './misato.ts';
import type { Ask, Models, Reply } from './model.ts';
import { readPicture, type PictureReply } from './picture-route.ts';
import { pictureWords } from './picture-words.ts';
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
  const sortieId = (await nervous.call('sorties.open', { title: cutText(question, 500), source: 'misato' })) as string;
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

/**
 * What a request may know of earlier pictures, by who plans it. A cloud route is not told of them at all, nor is anyone
 * here whose words go back to it, such as the judge of an action. A model here is told: then the whole request stays
 * here, its answer included, because that may repeat what the picture said.
 */
export function withPictures(
  host: PictureTurnHost,
  context: Turn[],
  stop: ChatStop | undefined,
): { context: Turn[]; kept?: { route: 'local'; kept: 'picture' } } {
  if (!context.some((t) => t.picture)) return { context };
  const models = host.home ? readConfig(host.home).models : {};
  if (plannedOn(models, stop?.route ? { route: stop.route } : {}).route === 'cloud')
    return { context: context.filter((t) => !t.picture) };
  return { context, kept: { route: 'local', kept: 'picture' } };
}
