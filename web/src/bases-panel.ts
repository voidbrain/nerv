import { Component, computed, DestroyRef, inject, signal } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import {
  BxBadge,
  BxDisclosure,
  BxTabPanel,
  BxTabs,
  BxTopologyMap,
  type TabItem,
  type TopologyPacket,
} from '@voidbrain/bricks/components';
import { basesMap, heartbeats } from '../../src/bases-map.ts';
import { basesView, basesWords, type BaseRow } from '../../src/bases-view.ts';
import { sameValue } from '../../src/dashboard-view.ts';
import { Language } from './language.ts';
import { RequestError, Session } from './session.ts';
import { ThemeService } from './theme.ts';
import { Panel } from './ui.ts';

/** Heartbeats arrive every few seconds: read the bases as often as the old page's feed. */
const POLL_MS = 10_000;

/**
 * F-130-T30: NERV bases on /full, moved from the old dashboard: each enrolled base of GET /api/bases with its state,
 * MAIN, address, key and when it was last heard, a peer's health reasons, and its Telegram route with Midori's API
 * state, route check and last send; revoked bases folded away; the header counts the bases online and Midori's state.
 * The Chronicle tab says planned: the old page has no live milestones either. This base's phone push and role models
 * are in Health and Models. F-130-T32: the topology map heads the Bases tab (src/bases-map.ts); a
 * peer's new heartbeat sends a packet to this base, and picking a base on the map marks its row. Rows and words in src/bases-view.ts.
 */
@Component({
  selector: 'nerv-bases-panel',
  imports: [Panel, BxBadge, BxDisclosure, BxTabs, BxTabPanel, BxTopologyMap, NgTemplateOutlet],
  template: `
    <nerv-panel [heading]="w().title" headingId="dash-bases" id="bases">
      <span panel-meta class="meta" data-testid="ba-sub">
        {{ view().online }} · <span [class]="view().midori.tone">● {{ view().midori.text }}</span>
      </span>
      @if (failure()) {
        <p class="warn" role="status" data-testid="ba-failed">{{ failure() }}</p>
      }
      <bx-tabs [label]="w().title" [tabs]="tabs()" [(selected)]="tab" data-testid="ba-tabs">
        <ng-template bxTabPanel="bases">
          @if (map(); as m) {
            <bx-topology-map
              [label]="m.label"
              [labels]="m.labels"
              [nodes]="m.nodes"
              [links]="m.links"
              [packets]="packets()"
              [(selected)]="picked"
            />
          }
          @for (b of view().rows; track b.id) {
            <ng-container *ngTemplateOutlet="base; context: { $implicit: b }" />
          } @empty {
            @if (read()) {
              <p class="meta" data-testid="ba-none">{{ w().none }}</p>
            }
          }
          @if (view().revoked.length) {
            <bx-disclosure [summary]="w().revoked(view().revoked.length)" data-testid="ba-revoked">
              @for (b of view().revoked; track b.id) {
                <ng-container *ngTemplateOutlet="base; context: { $implicit: b }" />
              }
            </bx-disclosure>
          }
        </ng-template>
        <ng-template bxTabPanel="chronicle">
          <p class="meta">{{ w().chronicleSub }}</p>
          <p class="meta" data-testid="ba-chronicle">{{ w().chroniclePlanned }}</p>
        </ng-template>
      </bx-tabs>
    </nerv-panel>
    <ng-template #base let-b>
      <div class="base" [class.picked]="picked() === b.id" [attr.data-base]="b.id">
        <p class="head">
          <strong [class]="b.tone">{{ b.title }}</strong>
          <span class="marks">
            @if (b.main) {
              <bx-badge tone="info" [attr.title]="w().mainWhat">{{ w().main }}</bx-badge>
            }
            <bx-badge [tone]="badge(b)">{{ b.state }}</bx-badge>
          </span>
        </p>
        <p class="meta">{{ b.where }}</p>
        @for (n of b.notes; track $index) {
          <p class="meta warn">{{ n }}</p>
        }
        @for (l of b.telegram; track $index) {
          <p class="meta">
            @if (l.tone) {
              <span [class]="l.tone">● {{ l.text }}</span>
            } @else {
              {{ l.text }}
            }
          </p>
        }
      </div>
    </ng-template>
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
      --bx-surface: var(--panel);
      --bx-surface-raised: var(--panel2);
      --bx-surface-sunken: var(--bg);
      --bx-disclosure-fg: var(--accent);
    }
    .meta {
      margin: 0;
      font-size: 13px;
      color: var(--muted);
    }
    .ok {
      color: var(--ok);
    }
    .warn {
      color: var(--warn);
    }
    .muted {
      color: var(--muted);
    }
    .base {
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
    .picked {
      padding-inline-start: 8px;
      box-shadow: inset 3px 0 var(--accent);
    }
    .marks {
      display: inline-flex;
      gap: 4px;
    }
  `,
})
export class BasesPanel {
  private readonly session = inject(Session);
  private readonly language = inject(Language);
  private readonly theme = inject(ThemeService);
  protected readonly tab = signal<string>('bases');
  private readonly body = signal<unknown>(null, { equal: sameValue });
  private readonly now = signal(Date.now());
  private readonly heard = new Map<string, string>();
  protected readonly packets = signal<readonly TopologyPacket[]>([]);
  protected readonly picked = signal<string | null>(null);
  protected readonly map = computed(() => basesMap(this.body(), this.now(), this.language.lang()), {
    equal: sameValue,
  });
  protected readonly read = signal(false);
  protected readonly failure = signal('');
  protected readonly w = computed(() => basesWords(this.language.lang(), this.theme.choice().theme === 'eva'));
  protected readonly view = computed(() => basesView(this.body(), this.language.lang(), { now: this.now() }));
  protected readonly tabs = computed<TabItem[]>(() => [
    { id: 'bases', label: this.w().bases },
    { id: 'chronicle', label: this.w().chronicle },
  ]);

  constructor() {
    void this.load();
    const timer = setInterval(() => void this.load(), POLL_MS);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }

  protected badge(b: BaseRow): 'ok' | 'warn' | 'neutral' {
    return b.tone === 'muted' ? 'neutral' : b.tone;
  }

  private async load(): Promise<void> {
    try {
      const body = await this.session.request('bases');
      const beats = heartbeats(body, this.heard);
      if (beats.length) this.packets.set(beats);
      this.body.set(body);
      this.now.set(Date.now());
      this.read.set(true);
      this.failure.set('');
    } catch (e) {
      this.failure.set(e instanceof RequestError ? e.message : String(e));
    }
  }
}
