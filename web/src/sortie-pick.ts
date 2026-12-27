import { effect, inject, signal, untracked, type Signal } from '@angular/core';
import { nextPick, sameValue, type SortiePick } from '../../src/dashboard-view.ts';
import { LiveFeed } from './live-feed.ts';
import { MisatoChat } from './misato-chat.ts';

/** F-130-T49: which sortie the full dashboard shows, and who picked it (`nextPick`); to be called where one can inject. */
export function sortiePick(): Signal<SortiePick> & { choose(id: string | null): void } {
  const feed = inject(LiveFeed);
  const chat = inject(MisatoChat);
  const pick = signal<SortiePick>({ id: null, by: 'page' }, { equal: sameValue });
  /** The sorties there were when a request went out, until its own is there. */
  let before: ReadonlySet<string> | undefined;
  const sent = chat.sent();
  effect(() => {
    if (chat.sent() !== sent) before = new Set(untracked(feed.sorties).map((s) => s.realId));
  });
  // It ended with no sortie, or in one that was there (an answer to a question): there is no new one to wait for.
  effect(() => {
    const { request, sortie } = chat.ended();
    if (request === untracked(chat.sent) && (!sortie || before?.has(sortie))) before = undefined;
  });
  effect(() => {
    const was = untracked(pick);
    const next = nextPick(was, feed.sorties(), before);
    if (next !== was && next.by === 'sent') before = undefined;
    pick.set(next);
  });
  // The owner picks a sortie, or lets it go with a second click.
  return Object.assign(pick.asReadonly(), { choose: (id: string | null) => pick.set({ id, by: 'owner' }) });
}
