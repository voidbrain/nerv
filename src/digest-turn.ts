import { cloudAllows } from './cloud-privacy.ts';
import { digestAsk, factLimit, parseDigest, type Digest, type Exchange } from './instrumentality.ts';
import { ModelError, type Ask, type Models } from './model.ts';
import { plannedOn } from './subscription-config.ts';

type Answer = Promise<{ text: string }>;

/** `instrumentality.digest`: on Misato's own route and model, because it reads the owner's own conversations. */
export async function digestTurn(
  read: Exchange[],
  models: Models,
  language: Parameters<typeof digestAsk>[1],
  by: { run: (ask: Ask) => Answer; subscription: (ask: Ask) => Answer },
): Promise<{ digest: Digest } | { error: string }> {
  const { route, subscribed } = plannedOn(models);
  if (!route) return { error: "No model route for Instrumentality (it uses Misato's)." };
  // F-156-T02: the digest reads whole conversations; on the cloud route only when the owner allows them.
  if (route === 'cloud' && !cloudAllows(models.cloud, 'conversation'))
    return {
      error: 'Cloud route refused: conversations may not be sent to the cloud (nerv models cloud allow conversation).',
    };
  // F-154-T08: nothing that another base asked or answered goes to the owner's subscription.
  // F-011-T20: what the owner sent as Local is in no digest that a cloud model writes.
  // F-142-T04: what a picture said is in no digest at all: a cloud model can be given that one later.
  const exchanges = read.filter((e) => !e.picture && !(subscribed && e.peer) && !(route === 'cloud' && e.local));
  if (!exchanges.length) return { digest: { summary: '', facts: [] } };
  try {
    const asked = digestAsk(exchanges, language, route);
    const reply = await (subscribed ? by.subscription(asked) : by.run(asked));
    const digest = parseDigest(reply.text, factLimit(exchanges.length));
    return digest ? { digest } : { error: 'The digest reply was not readable.' };
  } catch (e) {
    return { error: e instanceof ModelError ? e.message : 'Model route failed.' };
  }
}
