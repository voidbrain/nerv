import { effect, inject, signal, untracked } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { followSent, settlePick, startPick } from '../../src/sortie-pick.ts';
import { LiveFeed } from './live-feed.ts';

/**
 * F-130-T49: the sortie the full dashboard shows, `picked`: a click picks one, and with none picked a running sortie
 * is picked by itself, as on the old page (rule in src/sortie-pick.ts). `quiet` is true while the pick is not the
 * owner's click, so showing it scrolls nothing; `sent` picks the sortie of a request just sent from Comms. Called in
 * an injection context; the Workshop, Coding, Gauntlet and Apps pages show no sortie, so nothing is picked there.
 */
export function autoPick() {
  const feed = inject(LiveFeed);
  const data = inject(ActivatedRoute).snapshot.data;
  const off = ['workshop', 'coding', 'gauntlet', 'apps'].some((key) => data[key] === true);
  const picked = signal<string | null>(null);
  const quiet = signal(false);
  let state = startPick();
  effect(() => {
    const now = picked();
    const rows = feed.sorties();
    if (off) return;
    untracked(() => {
      state = settlePick({ ...state, picked: now }, rows);
      quiet.set(state.quiet);
      if (state.picked !== now) picked.set(state.picked);
    });
  });
  return {
    picked,
    quiet: quiet.asReadonly(),
    sent(sortieId: string): void {
      state = followSent(state, sortieId);
      quiet.set(true);
      picked.set(sortieId);
    },
  };
}
