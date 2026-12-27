import { Component, DestroyRef, ElementRef, computed, inject } from '@angular/core';
import { BxIconButton } from '@voidbrain/bricks/components';
import { allHeld, shownQueues } from '../../src/queue-rows.ts';
import { ForecastStore } from './forecast-store.ts';
import { Language } from './language.ts';
import { QueueHealthReading } from './queue-health.ts';

const EVERY_MS = 30_000;

/**
 * F-221-T03 (owner 2026-12-09, "header yes"): Pause all agents on the header line of every page, and Resume all once a
 * queue is held, through the queues' one stored control. Nothing shows while NERV cannot say which queues are held.
 * The header keeps the controls and the queues' health current for the whole page.
 */
@Component({
  selector: 'nerv-pause-all',
  imports: [BxIconButton],
  template: `
    @if (store.controlsRead()) {
      <!-- One button that changes, so a press from the keyboard keeps the focus. -->
      <bx-icon-button
        size="sm"
        data-testid="pause-all"
        [icon]="held() === 'all' ? 'play' : 'pause'"
        [label]="held() === 'all' ? t().qrResumeAll : t().qrPauseAll"
        (pressed)="press(held() === 'all' ? 'resume' : 'pause')"
      />
      @if (held() === 'some') {
        <bx-icon-button
          size="sm"
          icon="play"
          data-testid="resume-all"
          [label]="t().qrResumeAll"
          (pressed)="press('resume')"
        />
      }
    }
    <span class="said" role="status" data-testid="pause-all-said">{{ said() }}</span>
  `,
  styles: `
    :host {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      --bx-text: var(--bar-fg, var(--text));
      --bx-text-muted: var(--bar-fg, var(--text));
      --bx-border: var(--border);
      --bx-accent: var(--accent);
      --bx-surface-raised: var(--panel2);
    }
    .said {
      font-size: 12px;
      color: var(--bar-fg, var(--text));
    }
  `,
})
export class PauseAll {
  protected readonly store = inject(ForecastStore);
  private readonly reading = inject(QueueHealthReading);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  protected readonly t = inject(Language).t;
  protected readonly held = computed(() => {
    const controls = this.store.controls();
    return allHeld(shownQueues(this.store.saved(), this.reading.health(), controls), controls);
  });
  protected readonly said = computed(() => {
    const t = this.t();
    const pending = this.store.pendingAll();
    if (pending) return pending === 'pause' ? t.qrPausingAll : t.qrResumingAll;
    const failed = this.store.failedAll();
    if (!failed) return '';
    return !failed.answered ? t.qrAllSilent : failed.action === 'pause' ? t.qrPauseAllFailed : t.qrResumeAllFailed;
  });

  constructor() {
    void this.reading.read();
    const timer = setInterval(() => {
      void this.store.readControls();
      void this.reading.read();
    }, EVERY_MS);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }

  protected async press(action: 'pause' | 'resume'): Promise<void> {
    if (this.store.pendingAll()) return;
    await this.store.controlAll(action);
    this.reading.readSoon();
    // Resume all goes once nothing is held: the focus goes to the button that stays.
    setTimeout(() => {
      if (document.activeElement === document.body)
        this.host.nativeElement.querySelector<HTMLElement>('[data-testid="pause-all"] button')?.focus();
    });
  }
}
