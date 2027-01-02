import { Component, computed, DestroyRef, ElementRef, inject, signal } from '@angular/core';
import { BxCard, BxUsageMeter } from '@voidbrain/bricks/components';
import type { HostUsageReply } from '../../src/host-usage.ts';
import {
  HOST_POLL_MS,
  hostViews,
  remember,
  shouldPoll,
  sparkValues,
  type HostHistory,
  type HostWords,
} from '../../src/host-usage-view.ts';
import { Language } from './language.ts';
import { Session } from './session.ts';

/**
 * F-215-T03: the Mac and each base on the Dashboard: CPU, GPU, memory and each disk volume on a bx-usage-meter with a
 * sparkline of the last 5 minutes (kept here, in the browser). It asks GET /api/host-usage every few seconds only while
 * the panel is in view in a visible page: a hidden page or a scrolled-away panel makes no request.
 */
@Component({
  selector: 'nerv-host-usage-panel',
  imports: [BxCard, BxUsageMeter],
  template: `
    <bx-card class="nerv-panel" flow [heading]="t().hostUsageTitle" headingId="dash-host-usage" id="host-usage">
      <span bx-card-meta class="hu-muted">{{ failed() ? t().huFailed : views().length ? '' : t().huLoading }}</span>
      @for (h of views(); track h.id) {
        <section class="hu-host" [attr.data-host]="h.id" [attr.aria-label]="h.name">
          <h3>{{ h.name }}</h3>
          @if (h.waiting) {
            <p class="hu-muted">{{ t().huWaiting }}</p>
          }
          <div class="hu-meters">
            @for (m of h.metrics; track m.id) {
              <bx-usage-meter
                [label]="m.label"
                [value]="m.value"
                [limit]="m.limit"
                [unit]="m.unit"
                [detail]="m.detail"
                [samples]="spark(h.id, m.id)"
                [labels]="labels()"
              />
            }
          </div>
        </section>
      }
    </bx-card>
  `,
  styles: `
    :host {
      display: block;
      font-size: 0.85rem;
    }
    .hu-muted {
      color: var(--muted);
    }
    .hu-host h3 {
      margin: 8px 0 4px;
      font-size: 0.9rem;
    }
    .hu-meters {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(190px, 1fr));
      gap: 8px;
    }
  `,
})
export class HostUsagePanel {
  private readonly session = inject(Session);
  private readonly lang = inject(Language);
  private readonly el = inject<ElementRef<HTMLElement>>(ElementRef);
  protected readonly t = this.lang.t;
  private readonly reply = signal<HostUsageReply | null>(null);
  private readonly history = signal<HostHistory>(new Map());
  protected readonly failed = signal(false);
  private inView = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private busy = false;

  private readonly words = computed<HostWords>(() => {
    const t = this.t();
    return {
      cpu: t.huCpu,
      gpu: t.huGpu,
      memory: t.huMemory,
      disk: t.huDisk,
      load: t.huLoad,
      swap: t.huSwap,
      pressure: { normal: t.huPressureNormal, warn: t.huPressureWarn, critical: t.huPressureCritical },
      unavailable: t.huUnavailable,
      measuring: t.huMeasuring,
      noGpu: t.huNoGpu,
    };
  });
  protected readonly views = computed(() => {
    const r = this.reply();
    return r ? hostViews(r, this.t().huHere, this.words()) : [];
  });
  protected readonly labels = computed(() => {
    const t = this.t();
    return {
      ok: t.huOk,
      high: t.huHigh,
      full: t.huFull,
      unknown: t.huNotAvailable,
      of: t.huOf,
      recent: t.huRecent,
      latest: t.huLatest,
      min: t.huMin,
      max: t.huMax,
      empty: t.huEmpty,
    };
  });

  constructor() {
    const observer = new IntersectionObserver((entries) => {
      this.inView = entries.at(-1)?.isIntersecting ?? false;
      this.sync();
    });
    observer.observe(this.el.nativeElement);
    const visibility = () => this.sync();
    document.addEventListener('visibilitychange', visibility);
    inject(DestroyRef).onDestroy(() => {
      observer.disconnect();
      document.removeEventListener('visibilitychange', visibility);
      clearTimeout(this.timer);
    });
  }

  protected spark(host: string, metric: string): (number | null)[] {
    return sparkValues(this.history(), host, metric);
  }

  /** Starts asking when the panel is in view in a visible page; stops when it is not. */
  private sync(): void {
    const on = shouldPoll(document.visibilityState === 'visible', this.inView);
    if (!on) {
      clearTimeout(this.timer);
      this.timer = undefined;
    } else if (this.timer === undefined && !this.busy) void this.tick();
  }

  private async tick(): Promise<void> {
    this.busy = true;
    try {
      const reply = (await this.session.request('host-usage')) as HostUsageReply;
      this.reply.set(reply);
      this.history.set(remember(this.history(), this.views(), Date.now()));
      this.failed.set(false);
    } catch {
      this.failed.set(true);
    } finally {
      this.busy = false;
    }
    if (shouldPoll(document.visibilityState === 'visible', this.inView))
      this.timer = setTimeout(() => {
        this.timer = undefined;
        void this.tick();
      }, HOST_POLL_MS);
    else this.timer = undefined;
  }
}
