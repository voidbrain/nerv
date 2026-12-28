import { Component, DOCUMENT, DestroyRef, ElementRef, computed, inject, input, signal } from '@angular/core';
import { SwUpdate } from '@angular/service-worker';
import { BxButton } from '@voidbrain/bricks/components';
import type { messages } from './i18n';
import { UpdateWatch } from './update-watch.ts';

type Messages = { [K in keyof (typeof messages)['en']]: string };

/**
 * F-004-T01: a new build never reloads the page by itself. The service worker downloads it in the background; this
 * prompt says so and reloads only when the owner presses Reload. "Later" leaves this tab on the current version; the
 * next time NERV Agency is opened it starts on the new one. F-267-T03: after NERV's own update, seen by this page, the
 * page reloads once by itself, never over what the owner is writing (update-watch.ts).
 */
@Component({
  selector: 'nerv-update-prompt',
  imports: [BxButton],
  template: `<section class="update" [class.open]="shown() !== 'idle'" [attr.aria-label]="shown() !== 'idle' ? t().updateTitle : null">
    <p role="status">{{ shown() === 'broken' ? t().updateBroken : shown() === 'ready' ? t().updateReady : '' }}</p>
    @if (shown() !== 'idle') {
      <bx-button variant="primary" (pressed)="reload()" [disabled]="reloading()">{{ t().updateReload }}</bx-button>
      @if (shown() === 'ready') {
        <bx-button class="later" (pressed)="later()">{{ t().updateLater }}</bx-button>
      }
    }
  </section>`,
  styles: `
    .update {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 12px;
    }
    .update.open {
      border: 1px solid var(--accent);
      background: var(--panel);
      border-radius: 8px;
      padding: 12px 20px;
      margin-bottom: 20px;
    }
    p {
      margin: 0;
      flex: 1 1 240px;
      color: var(--text);
    }
    bx-button {
      --bx-control-height: 0;
      --bx-control-letter-spacing: normal;
      --bx-control-padding: 12px 17px;
      --bx-control-radius: 5px;
      --bx-font-size-md: 1em;
      --bx-font-weight-medium: 600;
      --bx-line-height-tight: normal;
    }
    .later {
      --bx-button-bg: transparent;
      --bx-control-border: transparent;
      --bx-control-padding: 8px;
      --bx-font-size-md: 13px;
      --bx-text: var(--muted);
    }
  `,
})
export class UpdatePrompt {
  readonly t = input.required<Messages>();
  readonly state = signal<'idle' | 'ready' | 'broken'>('idle');
  /** F-267-T03: while the update banner speaks (it reloads the page itself), this prompt says nothing. */
  protected readonly shown = computed(() => (this.watch.shown() ? 'idle' : this.state()));
  readonly reloading = signal(false);
  private readonly watch = inject(UpdateWatch);
  private readonly updates = inject(SwUpdate);
  private readonly document = inject(DOCUMENT);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  constructor() {
    if (!this.updates.isEnabled) return;
    const versions = this.updates.versionUpdates.subscribe((event) => {
      if (event.type === 'VERSION_READY' && this.state() !== 'broken') this.state.set('ready');
    });
    const broken = this.updates.unrecoverable.subscribe(() => this.state.set('broken'));
    // A tab left open for days still learns about a new build when it is shown again; no timer runs in the background.
    const check = () => {
      if (this.document.visibilityState === 'visible') this.updates.checkForUpdate().catch(() => undefined);
    };
    this.document.addEventListener('visibilitychange', check);
    inject(DestroyRef).onDestroy(() => {
      versions.unsubscribe();
      broken.unsubscribe();
      this.document.removeEventListener('visibilitychange', check);
    });
  }

  /** "Later" removes the button that has focus, so focus moves to the start of the main content instead of the page. */
  later() {
    this.state.set('idle');
    const main = this.host.nativeElement.closest('main');
    if (!main) return;
    if (!main.hasAttribute('tabindex')) main.setAttribute('tabindex', '-1');
    main.focus();
  }

  async reload() {
    this.reloading.set(true);
    try {
      // A worker that never answers must not leave Reload disabled for good: after 10 s the page reloads anyway.
      if (this.state() === 'ready')
        await Promise.race([this.updates.activateUpdate(), new Promise((done) => setTimeout(done, 10000))]);
    } catch {
      // The reload below still loads whatever version the worker now serves.
    }
    this.document.defaultView?.location.reload();
  }
}
