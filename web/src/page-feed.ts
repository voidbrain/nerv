import { computed, DestroyRef, effect, inject, signal, untracked, type Signal } from '@angular/core';
import { feedLabel } from '../../src/feed-label.ts';
import { Language } from './language.ts';
import { LiveFeed } from './live-feed.ts';
import { Session } from './session.ts';
import { UpdateWatch } from './update-watch.ts';

/** What a page's header and alert say about its live feed, and the time its clock shows. */
export interface PageFeed {
  label: Signal<string>;
  /** 403 and 5xx show the server's own message; an unreachable service says so. '' while reads work. */
  problem: Signal<string>;
  now: Signal<Date>;
}

/**
 * F-130-T33: a signed-in page on the shared LiveFeed, for Home and the Dashboard's shell alike: it reads while someone
 * is signed in and the page is visible, follows the service's language, and stops when the page goes. Call it in a
 * component's constructor or fields. `stale`: the page shows an older copy of its data.
 */
export function pageFeed(stale: () => boolean = () => false): PageFeed {
  const session = inject(Session);
  const feed = inject(LiveFeed);
  const lang = inject(Language);
  const updates = inject(UpdateWatch);
  const now = signal(new Date());
  effect(() => {
    const signedIn = !!session.token();
    untracked(() => (signedIn ? feed.start() : feed.stop()));
  });
  effect(() => {
    const language = feed.language();
    if (language) untracked(() => lang.set(language));
  });
  // A hidden page reads nothing; it reads and reconnects when it is visible again.
  const visibility = () => (document.hidden ? feed.pause() : feed.resume());
  document.addEventListener('visibilitychange', visibility);
  visibility();
  const tick = setInterval(() => now.set(new Date()), 1000);
  inject(DestroyRef).onDestroy(() => {
    clearInterval(tick);
    document.removeEventListener('visibilitychange', visibility);
    feed.stop();
    feed.resume();
  });
  return {
    now,
    label: computed(() => {
      // F-267-T03: off for its own update, not a lost connection.
      if (updates.off()) return lang.t().feedUpdating;
      return feedLabel(lang.t(), {
        signedIn: !!session.token(),
        mode: feed.mode(),
        problem: !!feed.problem(),
        stale: stale(),
      });
    }),
    problem: computed(() => {
      const problem = feed.problem(),
        t = lang.t();
      if (!problem) return '';
      return problem.kind === 'offline'
        ? t.feedOffline + '.'
        : `${t.feedServerError} (${problem.status}): ${problem.message}`;
    }),
  };
}
