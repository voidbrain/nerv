import { withContext } from './comms-view.ts';
import { hides, type SortieEvent } from './events.ts';
import type { Turn } from './misato.ts';
import { routeAfterWait, type PictureTurnHost } from './picture-turn.ts';

/**
 * Restore through bounded event pages, keeping the original request and the latest clarification context: with its
 * secrets, which only the nervous process's memory has, or `secretGone` when they are lost (B-598-T02).
 */
export async function clarificationHistory(host: PictureTurnHost, sortieId: string) {
  const events: SortieEvent[] = [];
  let after = 0;
  for (;;) {
    const page = (await host.nervous.call('misato.said', { sortieId, after })) as SortieEvent[];
    if (!page.length) break;
    events.push(...page);
    after = page.at(-1)!.sequence;
  }
  const request = events.find((e) => e.kind === 'misato.request');
  const original = request?.kind === 'misato.request' ? request.payload.text : '';
  const about = request?.kind === 'misato.request' ? (request.payload.about ?? '') : '';
  const context: Turn[] = [];
  for (const e of events) {
    if (e.kind === 'misato.asked')
      context.push({ request: context.length ? context.at(-1)!.request : original, reply: e.payload.text });
    if (e.kind === 'misato.answered') context.push({ request: e.payload.text });
  }
  // The current answer is the request, not an earlier exchange. Always retain the original intent.
  context.pop();
  const earlier = context.slice(-2);
  if (earlier[0]?.request !== original) earlier.unshift({ request: original });
  const advice = events.find((e) => e.kind === 'misato.consult');
  const answer = events.filter((e) => e.kind === 'misato.answered').at(-1);
  return {
    answer: answer?.kind === 'misato.answered' ? answer.payload.text : undefined,
    secretGone: events.some((e) => e.kind.startsWith('misato.') && e.kind !== 'misato.reply' && hides(e.payload)),
    steps: events.flatMap((e) => (e.kind === 'misato.step' ? [e.payload.step] : [])),
    context: earlier.map((t) => ({
      request: (t.request === original ? withContext(original, about) : t.request).slice(0, 1000),
      ...(t.reply ? { reply: t.reply.slice(0, 1000) } : {}),
    })),
    advice: advice?.kind === 'misato.consult' ? advice.payload.advice : undefined,
    conversation: request?.kind === 'misato.request' ? request.payload.conversation : undefined,
    original,
    route: await routeAfterWait(host, events),
    /** All the owner wrote here before the current answer, whole and without the page: `context` holds less. */
    said: [original, ...events.flatMap((e) => (e.kind === 'misato.answered' ? [e.payload.text] : [])).slice(0, -1)],
  };
}
