import { Component, DestroyRef, effect, inject, signal } from '@angular/core';
import { BxAlert } from '@voidbrain/bricks/components';
import { Language } from './language.ts';
import { Session } from './session.ts';

/** GET /api/stalls (src/stall-notices.ts, StallsView); copied, as importing that module pulls Node-only code into the web build. */
interface StallsView {
  stalls: { key: string; line: string }[];
}

/** Reread this often, so a stall that clears leaves the list while Your turn stays open. */
const EVERY_MS = 60_000;

/**
 * F-191-T16: the stall notices the service said (F-191-T01, GET /api/stalls) at the top of Your turn: one Bricks
 * bx-alert each, warn tone and read in place, with what waits and since when in the page's language. Nothing is
 * shown when nothing stalls or the list cannot be read: Your turn stays as it was.
 */
@Component({
  selector: 'nerv-stall-alerts',
  imports: [BxAlert],
  template: `
    @if (stalls().length) {
      <ul class="stalls bx-stack bx-gap-2" data-testid="wg-stalls" [attr.aria-label]="t().wgStalls">
        @for (s of stalls(); track s.key) {
          <li><bx-alert tone="warn">{{ s.line }}</bx-alert></li>
        }
      </ul>
    }
  `,
  styles: `
    /* bx-alert reads the Bricks tokens: map them to the workspace's, as the group panel does, never Bricks' light defaults. */
    :host {
      display: block;
      --bx-alert-fg: var(--text);
      --bx-surface-raised: var(--panel2);
      --bx-warn: var(--warn);
    }
    .stalls {
      list-style: none;
      margin: 0 0 var(--bx-space-3);
      padding: 0;
    }
  `,
})
export class StallAlerts {
  private readonly session = inject(Session);
  private readonly language = inject(Language);
  protected readonly t = this.language.t;
  protected readonly stalls = signal<StallsView['stalls']>([]);

  constructor() {
    effect(() => void this.load(this.language.lang()));
    const timer = setInterval(() => void this.load(this.language.lang()), EVERY_MS);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }

  private latest = 0;
  /** Only the latest read is shown: an older answer (a timer's, before a language change) arriving last is dropped. */
  private async load(language: string): Promise<void> {
    const read = ++this.latest;
    let stalls: StallsView['stalls'] = [];
    try {
      stalls = ((await this.session.request('stalls?language=' + language)) as StallsView).stalls;
    } catch {
      /* unreadable: Your turn stays as it was, with no list */
    }
    if (read === this.latest) this.stalls.set(stalls);
  }
}
