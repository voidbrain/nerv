/**
 * B-298: hovering from card to card flashed the normal state in the gap between them. Leaving a card keeps its
 * highlight for HOVER_HOLD_MS; entering another card within it switches straight to that card; a keyboard move or
 * Escape clears at once. Plain TypeScript, no framework.
 */
export const HOVER_HOLD_MS = 150;

export interface HoverHold {
  /** A card is hovered or focused: light it now, dropping any pending clear. */
  show(id: string): void;
  /** The pointer left a card: clear after the hold, unless another card is shown first. */
  leave(): void;
  /** Clear now (blur, Escape), dropping any pending clear. */
  clear(): void;
}

export function hoverHold(set: (id: string) => void, ms = HOVER_HOLD_MS): HoverHold {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const stop = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
  return {
    show(id) {
      stop();
      set(id);
    },
    leave() {
      stop();
      timer = setTimeout(() => {
        timer = null;
        set('');
      }, ms);
    },
    clear() {
      stop();
      set('');
    },
  };
}
