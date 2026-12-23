import { Component, DOCUMENT, DestroyRef, computed, effect, inject, signal, untracked } from '@angular/core';
import { BxAlert, BxButton, BxSpinner } from '@voidbrain/bricks/components';
import { updateBanner } from '../../src/update-banner.ts';
import { Language } from './language.ts';
import { LiveFeed } from './live-feed.ts';
import { Session } from './session.ts';
import { UpdateWatch } from './update-watch.ts';

/**
 * F-267-T03: above every page, while NERV updates: the running step and its time, that NERV is off and comes back, and
 * how the update ended. The words come from src/update-banner.ts; Bricks draws the alert, the spinner and the button.
 */
@Component({
  selector: 'nerv-update-banner',
  imports: [BxAlert, BxButton, BxSpinner],
  template: `
    @if (banner(); as b) {
      <!-- The spinner's label is a polite status: with it the alert stays quiet, so a step is announced once. -->
      <bx-alert [tone]="b.tone" [announce]="b.busy ? 'none' : 'polite'" data-testid="update-banner">
        <p class="head">
          @if (b.busy) {
            <bx-spinner [label]="b.text" />
          } @else {
            <strong>{{ b.text }}</strong>
          }
          @if (b.time) {
            <span class="time" aria-hidden="true">{{ b.time }}</span>
          }
        </p>
        @for (line of b.lines; track $index) {
          <p>{{ line }}</p>
        }
        @if (b.command) {
          <p><code>{{ b.command }}</code></p>
        }
        @if (b.action) {
          <bx-button bx-alert-actions variant="secondary" (pressed)="act(b.action)">{{
            b.action === 'reload' ? t().updateReload : t().updateClose
          }}</bx-button>
        }
      </bx-alert>
    }
  `,
  styles: `
    /* The Bricks parts read the Bricks tokens: map them to the page's, which this line sits above (styles.css :root). */
    :host {
      display: block;
      --bx-alert-fg: var(--text);
      --bx-text: var(--text);
      --bx-border: var(--line);
      --bx-surface-raised: var(--panel);
      --bx-info: var(--accent);
      --bx-ok: var(--accent);
      --bx-warn: var(--error);
      --bx-danger: var(--error);
    }
    bx-alert {
      margin: var(--bx-space-3);
    }
    bx-spinner {
      --bx-text-muted: var(--text);
      --bx-border: var(--line);
      font-weight: 600;
    }
    p {
      margin: var(--bx-space-1) 0;
      color: var(--text);
    }
    .head {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: var(--bx-space-2);
    }
    .time {
      font-variant-numeric: tabular-nums;
    }
    code {
      overflow-wrap: anywhere;
    }
  `,
})
export class UpdateBannerLine {
  protected readonly t = inject(Language).t;
  private readonly lang = inject(Language).lang;
  private readonly watch = inject(UpdateWatch);
  private readonly now = signal(Date.now());
  protected readonly banner = computed(() => updateBanner(this.watch.seen(), this.now(), this.lang()));

  constructor() {
    const document = inject(DOCUMENT),
      session = inject(Session),
      feed = inject(LiveFeed);
    const look = () => {
      if (!document.hidden) void this.watch.look();
    };
    // At once on sign-in and when the dashboard's stream says that the update moved; else on the timer below.
    effect(() => {
      session.token();
      feed.updaterMoved();
      untracked(look);
    });
    effect((done) => {
      const timer = setInterval(look, this.watch.every());
      done(() => clearInterval(timer));
    });
    effect((done) => {
      if (!this.watch.shown()) return;
      const tick = () => this.now.set(Date.now());
      untracked(tick);
      const timer = setInterval(tick, 1000);
      done(() => clearInterval(timer));
    });
    document.addEventListener('visibilitychange', look);
    inject(DestroyRef).onDestroy(() => document.removeEventListener('visibilitychange', look));
  }

  protected act(action: 'reload' | 'close'): void {
    if (action === 'reload') void this.watch.reload();
    else this.watch.close();
  }
}
