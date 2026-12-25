import { Component, computed, DestroyRef, inject, signal } from '@angular/core';
import { BxAvatar, BxBadge, BxTabPanel, BxTabs, type TabItem } from '@voidbrain/bricks/components';
import { sameValue } from '../../src/dashboard-view.ts';
import { elapsed, PILOT_TABS, pilotsView, pilotsWords, thinkingRows, type PilotTab } from '../../src/pilots-view.ts';
import { Language } from './language.ts';
import { PilotNames } from './pilot-names.ts';
import { RequestError, Session } from './session.ts';
import { ThemeService } from './theme.ts';
import { Panel } from './ui.ts';

/** The roster and who is thinking, re-read as often as the old page's feed. */
const POLL_MS = 10_000;
const BADGE_TONE: Record<PilotTab, 'info' | 'warn' | 'ok' | 'neutral'> = {
  prototype: 'info',
  test: 'warn',
  production: 'ok',
  retired: 'neutral',
};

/**
 * F-130-T29: the Marduk Institute on /full, moved from the old dashboard: who is thinking now (GET /api/thinking: pilot,
 * role, model, sortie, and a time the browser counts, in a polite live region; never an EVA job), the generic pilot,
 * and the specialists of GET /api/pilots under the Proto, Test, Prod and Retired tabs, each marked THINKING while it
 * thinks. Pilot models change in the Models panel (F-161-T02), its names on its card (F-130-T31). Rows and words in src/pilots-view.ts.
 */
@Component({
  selector: 'nerv-pilots-panel',
  imports: [Panel, BxTabs, BxTabPanel, BxBadge, BxAvatar, PilotNames],
  template: `
    <nerv-panel [heading]="w().pilotsTitle" headingId="dash-pilots" id="pilots">
      <div class="thinking" role="status" aria-live="polite" data-testid="pi-thinking">
        @for (t of thinking(); track t.id) {
          <p class="meta">
            <span class="dot" aria-hidden="true"></span> {{ t.text }} ·
            <span [attr.aria-hidden]="true">{{ w().thinkingFor(since(t.startedAt)) }}</span>
          </p>
        }
      </div>
      @if (failure()) {
        <p class="warn" role="status" data-testid="pi-failed">{{ failure() }}</p>
      }
      <div class="pilot" data-pilot="generic">
        <p class="head">
          <span class="who"
            ><bx-avatar [name]="w().generic" [src]="silhouette" size="md" [pixelated]="true" [decorative]="true" /><strong>{{
              w().generic
            }}</strong></span
          >
          <span class="marks">
            @if (view().generic.thinking) {
              <bx-badge tone="info">{{ w().thinking }}</bx-badge>
            }
            <bx-badge tone="neutral">{{ w().genericBadge }}</bx-badge>
          </span>
        </p>
        <p class="meta">{{ view().generic.line }}</p>
      </div>
      @if (read()) {
        @if (view().empty) {
          <p class="meta" data-testid="pi-empty">{{ w().none }}</p>
        }
        <bx-tabs [label]="w().pilotsTitle" [tabs]="tabs()" [(selected)]="tab" data-testid="pi-tabs">
          @for (s of stages; track s) {
            <ng-template [bxTabPanel]="s">
              @for (p of view().rows[s]; track p.id) {
                <div class="pilot" [attr.data-pilot]="p.id">
                  <p class="head">
                    <span class="who"
                      ><bx-avatar [name]="p.name" [src]="silhouette" size="md" [pixelated]="true" [decorative]="true" /><strong>{{
                        p.name
                      }}</strong>
                      @if (p.secondName) {
                        <span class="meta">{{ p.secondName }}</span>
                      }</span
                    >
                    <span class="marks">
                      @if (p.thinking) {
                        <bx-badge tone="info">{{ w().thinking }}</bx-badge>
                      }
                      <bx-badge [tone]="tone[s]">{{ p.badge }}</bx-badge>
                    </span>
                  </p>
                  <p class="meta">{{ p.line }}</p>
                  <nerv-pilot-names [pilot]="p" (saved)="roster($event)" />
                </div>
              } @empty {
                <p class="meta">{{ w().noneHere }}</p>
              }
            </ng-template>
          }
        </bx-tabs>
      } @else {
        <p class="meta">{{ w().reading }}</p>
      }
    </nerv-panel>
  `,
  styles: `
    :host {
      display: block;
      min-width: 0;
    }
    /* The Bricks pieces read the Bricks tokens: map them to the workspace's. */
    nerv-panel {
      --bx-text: var(--text);
      --bx-text-muted: var(--muted);
      --bx-border: var(--border);
      --bx-accent: var(--accent);
      --bx-on-accent: var(--brand-fg);
      --bx-on-status: var(--brand-fg);
      --bx-info: var(--accent);
      --bx-ok: var(--ok);
      --bx-warn: var(--warn);
      --bx-danger: var(--danger);
      --bx-surface: var(--panel);
      --bx-surface-raised: var(--panel2);
      --bx-surface-sunken: var(--bg);
    }
    .meta {
      margin: 0;
      font-size: 13px;
      color: var(--muted);
    }
    .warn {
      margin: 0;
      font-size: 13px;
      color: var(--warn);
    }
    .dot {
      display: inline-block;
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background: var(--accent);
    }
    .thinking:not(:empty) {
      margin-bottom: 8px;
    }
    .pilot {
      padding: 8px 0;
      border-bottom: 1px solid var(--border);
      overflow-wrap: anywhere;
    }
    .head {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: center;
      gap: 8px;
      margin: 0;
      font-size: 14px;
    }
    /* The neutral silhouette, the same size on every card, before the call name. */
    .who {
      display: inline-flex;
      align-items: center;
      gap: 8px;
    }
    .marks {
      display: inline-flex;
      gap: 4px;
    }
  `,
})
export class PilotsPanel {
  private readonly session = inject(Session);
  private readonly language = inject(Language);
  private readonly theme = inject(ThemeService);
  protected readonly stages = PILOT_TABS;
  /** F-109-T04 (owner 2026-11-20, 3A): one neutral pixel silhouette, the same on every card. */
  protected readonly silhouette = 'pilots/silhouette.svg';
  protected readonly tone = BADGE_TONE;
  protected readonly tab = signal<string>('prototype');
  private readonly pilotsBody = signal<unknown>(null, { equal: sameValue });
  private readonly thinkingBody = signal<unknown>(null, { equal: sameValue });
  private readonly now = signal(Date.now());
  protected readonly read = signal(false);
  protected readonly failure = signal('');
  private readonly eva = computed(() => this.theme.choice().theme === 'eva');
  protected readonly w = computed(() => pilotsWords(this.language.lang(), this.eva()));
  protected readonly view = computed(() => pilotsView(this.pilotsBody(), this.thinkingBody(), this.language.lang()));
  protected readonly thinking = computed(() => thinkingRows(this.thinkingBody(), this.language.lang(), this.eva()));
  protected readonly tabs = computed<TabItem[]>(() =>
    PILOT_TABS.map((s) => ({ id: s, label: `${this.w().tabs[s]} ${this.view().counts[s]}` })),
  );

  constructor() {
    void this.load();
    const poll = setInterval(() => void this.load(), POLL_MS);
    // The elapsed time is counted here, once a second, only while something thinks.
    const tick = setInterval(() => {
      if (this.thinking().length) this.now.set(Date.now());
    }, 1000);
    inject(DestroyRef).onDestroy(() => {
      clearInterval(poll);
      clearInterval(tick);
    });
  }

  protected since(startedAt: string): string {
    return elapsed(startedAt, this.now());
  }

  /** The roster a saved name answered with, beside the generic pilot read before. */
  protected roster(pilots: unknown): void {
    this.pilotsBody.update((body) => ({ ...(body as object | null), pilots }));
  }

  private async load(): Promise<void> {
    try {
      const [pilots, thinking] = await Promise.all([this.session.request('pilots'), this.session.request('thinking')]);
      this.pilotsBody.set(pilots);
      this.thinkingBody.set(thinking);
      this.now.set(Date.now());
      this.read.set(true);
      this.failure.set('');
    } catch (e) {
      this.failure.set(e instanceof RequestError ? e.message : String(e));
    }
  }
}
