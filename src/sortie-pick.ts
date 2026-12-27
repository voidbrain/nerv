import type { SortieStatus } from './dashboard-view.ts';

/** What the pick needs of a sortie. */
export type PickRow = { realId: string; status: SortieStatus };

/**
 * F-130-T49: the sortie the full dashboard shows. `set` is what this rule last left in `picked`: a `picked` that
 * differs is the owner's click. `quiet` says the pick was not a click, so showing it does not scroll anything.
 */
export type PickState = {
  picked: string | null;
  set: string | null;
  auto: boolean;
  deselected: boolean;
  quiet: boolean;
};

export function startPick(): PickState {
  return { picked: null, set: null, auto: false, deselected: false, quiet: false };
}

/**
 * As the old page's poll (live.js, owner 2026-11-05: by default the dashboard shows the real state): with nothing
 * picked, a running sortie is picked; one picked this way is let go when it ends; a sortie the owner clicked stays;
 * after the owner lets one go, nothing is picked by itself until a request is sent.
 */
export function settlePick(state: PickState, rows: readonly PickRow[]): PickState {
  let { picked, auto, deselected, quiet } = state;
  if (picked !== state.set) {
    auto = false;
    quiet = false;
    deselected = picked === null;
  }
  const running = rows.find((r) => r.status === 'active');
  if (picked === null && !deselected && running) {
    picked = running.realId;
    auto = true;
    quiet = true;
  } else if (auto && picked !== null && !rows.some((r) => r.realId === picked && r.status === 'active')) {
    picked = null;
    auto = false;
    quiet = false;
  }
  return { picked, set: picked, auto, deselected, quiet };
}

/** A request just sent from Comms: its sortie is picked, whatever was picked before, without moving the page. */
export function followSent(state: PickState, sortieId: string): PickState {
  return { ...state, picked: sortieId, set: sortieId, auto: false, deselected: false, quiet: true };
}
