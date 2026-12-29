import { afterNextRender, Component, inject, input, type DestroyRef, type Injector } from '@angular/core';
import { Language } from './language.ts';
import type { PlacedNode } from './work-graph-layout.ts';

/** F-205-T02: the line above a view that says which steps are drawn, and that the chosen one is not among them. */
@Component({
  selector: 'nerv-window-line',
  template: `
    @if (line()) {
      <p class="wg-window" data-testid="wg-window-pos" aria-live="polite">{{ line() }}</p>
    }
    @if (missing()) {
      <p class="wg-window" data-testid="wg-not-shown" role="status">
        {{ t().wgNotShown.replace('{id}', missing()) }}
      </p>
    }
  `,
  styles: `
    .wg-window {
      margin: 0 0 6px;
      font-size: 12px;
      color: var(--muted);
    }
  `,
})
export class WindowLine {
  readonly line = input('');
  /** The short id of the chosen step when the view does not hold it. */
  readonly missing = input('');
  protected readonly t = inject(Language).t;
}

/** What was on screen when it was last looked at: the cards as they were placed, and the screen's top among them. */
export interface Place {
  nodes: readonly PlacedNode[];
  /** The card that stays: the selected one when it is on screen, else the first below the top; -1 at the start. */
  at: number;
  /** That card is the selected one, and wholly on screen: it stays so. */
  whole: boolean;
  top: number;
  /** The layout; a place in one says nothing in another. */
  kind: string;
}

/** The drawing, its box and the boxes that clip it on screen now. */
interface OnScreen {
  stage: Element;
  box: DOMRect;
  clips: readonly DOMRect[];
  zoom: number;
  kind: string;
}

/** Where the reader is among the placed cards. */
export function placeNow(on: OnScreen, nodes: readonly PlacedNode[], selected: string): Place {
  const top = (Math.max(0, ...on.clips.map((c) => c.top)) - on.box.top) / on.zoom;
  const bottom = (Math.min(innerHeight, ...on.clips.map((c) => c.bottom)) - on.box.top) / on.zoom;
  const chosen = nodes.findIndex((p) => p.node.id === selected && p.y < bottom && p.y + p.height > top);
  const at = chosen >= 0 ? chosen : top > 0 ? nodes.findIndex((p) => p.y >= top) : -1;
  const card = nodes[chosen];
  const whole = !!card && card.y >= top - 1 && card.y + card.height <= bottom + 1;
  return { nodes, top, at, whole, kind: on.kind };
}

/**
 * Scrolls so that the reader's card is where it was on screen, after a refresh took steps away above or another number
 * of cards fits in a row; the next card that is still there, when that one went. True when it scrolled.
 */
export function putBack(on: OnScreen, was: Place, now: Place): boolean {
  if (was.at < 0 || was.kind !== now.kind || was.nodes === now.nodes) return false;
  const y = new Map(now.nodes.map((p) => [p.node.id, p.y]));
  const kept = was.nodes.slice(was.at).find((p) => y.has(p.node.id));
  const by = kept ? (y.get(kept.node.id)! - kept.y + was.top - now.top) * on.zoom : 0;
  if (Math.abs(by) < 1) return false;
  scrollBox(on.stage)?.scrollBy(0, by);
  return true;
}

/** The box that scrolls `el`: its nearest one with more in it than it shows, else the page. */
function scrollBox(el: Element): Element | null {
  for (let box = el.parentElement; box; box = box.parentElement)
    if (box.scrollHeight > box.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(box).overflowY)) return box;
  return document.scrollingElement;
}

/** Calls `then` once a frame on any scroll, and when the window changes its size. */
export function onScrollFrame(destroy: DestroyRef, then: () => void): void {
  let frame = 0;
  const onScroll = () => {
    if (!frame) frame = requestAnimationFrame(() => ((frame = 0), then()));
  };
  document.addEventListener('scroll', onScroll, { capture: true, passive: true });
  addEventListener('resize', onScroll);
  destroy.onDestroy(() => {
    document.removeEventListener('scroll', onScroll, { capture: true });
    removeEventListener('resize', onScroll);
    cancelAnimationFrame(frame);
  });
}

/** Owner 2026-12-16 ("room"): tells the page how wide the open sheet is (web/src/styles.css). */
export function sheetRoom(sheet: Element | null | undefined, cleanup: (then: () => void) => void): void {
  if (!sheet || typeof ResizeObserver !== 'function') return;
  const style = document.documentElement.style;
  const observer = new ResizeObserver(() =>
    style.setProperty('--wg-sheet-room', Math.round(sheet.getBoundingClientRect().width) + 'px'),
  );
  observer.observe(sheet);
  cleanup(() => {
    observer.disconnect();
    style.removeProperty('--wg-sheet-room');
  });
}

/**
 * The step's card gets the focus once it is drawn, unless something else has it: after a move to another lane, which
 * draws it anew, and after the chip that ends the chain, which goes with it.
 */
export function focusDrawn(host: HTMLElement, card: string, injector: Injector): void {
  afterNextRender(
    () => {
      if (document.activeElement && document.activeElement !== document.body) return;
      host.querySelector<HTMLElement>(card)?.focus();
    },
    { injector },
  );
}
