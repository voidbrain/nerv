import { Component, ElementRef, computed, inject, input, signal } from '@angular/core';
import { BxAlert, BxButton, BxDialog, BxIconButton } from '@voidbrain/bricks/components';
import { BxStatusRow } from '@voidbrain/bricks/patterns';
import { nearWhen } from '../../src/dates.ts';
import type { QueueJob } from '../../src/queue-idle.ts';
import { controlRows, type ControlRow } from '../../src/queue-rows.ts';
import { queueName, type QueueControlAction } from '../../src/queue-runs.ts';
import { stepName } from '../../src/running-agents.ts';
import { ForecastStore } from './forecast-store.ts';
import { Language } from './language.ts';
import { QueueHealthReading } from './queue-health.ts';

const TONES = {
  working: 'ok',
  waiting: 'neutral',
  idle: 'neutral',
  unknown: 'neutral',
  stuck: 'danger',
  paused: 'warn',
  stopped: 'warn',
} as const;

/** What a row's buttons do; a queue is removed from its menu on the River (F-185-T43). */
export type QueueButton = Exclude<QueueControlAction, 'remove'>;

/** "Pause Q-01": the name of a queue's button, here and on the calendar's night lane. */
export function queueActionLabel(
  t: { rvPause: string; rvStop: string; rvResume: string },
  action: QueueButton,
  queue: number,
): string {
  return `${{ pause: t.rvPause, stop: t.rvStop, resume: t.rvResume }[action]} ${queueName(queue)}`;
}

/** F-185-T21: "runs NERV F-101-T01 (claude)": the job of a queue that works. */
export const jobText = (job: QueueJob, t: { queueRuns: string }): string =>
  t.queueRuns.replace('{step}', stepName(job.step)).replace('{runner}', job.runner);

/**
 * F-221-T03: one row per queue with its state in words, why it starts nothing, and Pause or Resume and Stop, through
 * the one stored control the River's menu uses too (F-164-T93). Stop asks once in a dialog first.
 */
@Component({
  selector: 'nerv-queue-rows',
  imports: [BxAlert, BxButton, BxDialog, BxIconButton, BxStatusRow],
  template: `
    @if (store.controlsRead() === false) {
      <bx-alert tone="warn" announce="polite" data-testid="queue-unread">{{ t().rvControlsUnread }}</bx-alert>
    }
    @for (f of failures(); track f.queue) {
      <bx-alert tone="danger" announce="assertive" data-testid="queue-failed">
        {{ f.words }}
        <span bx-alert-actions>
          <bx-button size="sm" (pressed)="send(f.queue, f.action)">{{ t().rvTryAgain }}</bx-button>
          <bx-button size="sm" variant="ghost" (pressed)="store.dismissFailed(f.queue)">{{ t().rvDismiss }}</bx-button>
        </span>
      </bx-alert>
    }
    <p class="bx-sr-only" role="status">{{ changing() }}</p>
    <ul>
      @for (r of rows(); track r.queue) {
        <li [attr.data-queue-row]="r.queue">
          <bx-status-row [label]="name(r)" [status]="state(r)" [tone]="tones[r.state]" [detail]="detail(r)">
            @if (r.hold; as hold) {
              <!-- One button that changes, so a press from the keyboard keeps the focus. -->
              <bx-icon-button
                bx-status-row-actions
                size="sm"
                data-queue-button="hold"
                [icon]="hold === 'pause' ? 'pause' : 'play'"
                [label]="label(hold, r.queue)"
                (pressed)="act(r.queue, hold)"
              />
            }
            @if (r.stop) {
              <bx-icon-button
                bx-status-row-actions
                size="sm"
                icon="stop"
                data-queue-button="stop"
                [label]="label('stop', r.queue)"
                (pressed)="act(r.queue, 'stop')"
              />
            }
          </bx-status-row>
        </li>
      }
    </ul>
    <bx-dialog
      data-testid="queue-stop"
      [dismissible]="true"
      [open]="asking()"
      [heading]="t().qrStopHeading.replace('{queue}', queueName(asked().queue))"
      (closed)="asking.set(false)"
    >
      <p>{{ t().qrStopText }}</p>
      <bx-button bx-dialog-actions data-testid="queue-stop-no" (pressed)="asking.set(false)">{{ t().cancel }}</bx-button>
      <bx-button bx-dialog-actions variant="danger" data-testid="queue-stop-yes" (pressed)="yes()">{{
        t().rvStop
      }}</bx-button>
    </bx-dialog>
  `,
  styles: `
    :host {
      display: grid;
      gap: var(--bx-space-2);
      min-inline-size: 0;
      --bx-text: var(--text);
      --bx-text-muted: var(--muted);
      --bx-border: var(--border);
      --bx-control-border: var(--border);
      --bx-surface: var(--panel);
      --bx-surface-raised: var(--panel2);
      --bx-surface-sunken: var(--bg);
      --bx-accent: var(--accent);
      --bx-on-accent: var(--brand-fg);
      --bx-on-status: var(--brand-fg);
      --bx-ok: var(--ok);
      --bx-warn: var(--warn);
      --bx-danger: var(--danger);
      --bx-list-row-bg: var(--panel2);
      --bx-list-row-border: var(--border);
      --bx-list-row-detail: var(--muted);
      --bx-dialog-bg: var(--panel);
      --bx-dialog-fg: var(--text);
      --bx-alert-fg: var(--text);
      --bx-dialog-border: var(--border);
    }
    ul {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(min(100%, 320px), 1fr));
      gap: var(--bx-space-1) var(--bx-space-2);
      margin: 0;
      padding: 0;
      list-style: none;
    }
    p {
      margin: 0;
    }
  `,
})
export class QueueRows {
  /** F-174-T07: what the agents panel says of each queue's agent, after why it starts nothing. */
  readonly about = input<{ lines: ReadonlyMap<number, string>; unknown: string } | null>(null);
  protected readonly store = inject(ForecastStore);
  private readonly reading = inject(QueueHealthReading);
  private readonly language = inject(Language);
  protected readonly t = this.language.t;
  protected readonly tones = TONES;
  protected readonly queueName = queueName;
  protected readonly rows = computed(() =>
    controlRows(this.store.saved(), this.store.controlsRead() ? this.store.controls() : null, this.reading.health()),
  );
  /** The question before a Stop: whether it is open, for which queue, and what takes the focus after the yes. */
  protected readonly asking = signal(false);
  protected readonly asked = signal<{ queue: number; back?: () => HTMLElement | null }>({ queue: 1 });
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  /** A change on its way, for a screen reader; the row shows it. */
  protected readonly changing = computed(() =>
    this.rows()
      .filter((r) => this.pending(r.queue))
      .map((r) => `${queueName(r.queue)}: ${this.state(r)}`)
      .join('. '),
  );
  protected readonly failures = computed(() => {
    const t = this.t();
    const words = { pause: t.rvPauseFailed, stop: t.rvStopFailed, resume: t.rvResumeFailed, remove: t.rvRemoveFailed };
    return [...this.store.failed()].map(([queue, { action, answered }]) => ({
      queue,
      action,
      words: (answered ? words[action] : t.rvControlSilent).replace('{queue}', queueName(queue)),
    }));
  });

  private pending(queue: number): QueueControlAction | null {
    return this.store.pending().get(queue) ?? this.store.pendingAll();
  }

  protected name(r: ControlRow): string {
    return r.night ? `${queueName(r.queue)} · ${this.t().rvNight} ${r.night.from}–${r.night.to}` : queueName(r.queue);
  }

  protected state(r: ControlRow): string {
    const t = this.t();
    const pending = this.pending(r.queue);
    if (pending) return { pause: t.rvPausing, stop: t.rvStopping, resume: t.rvResuming, remove: t.rvRemoving }[pending];
    if (r.state === 'stuck' && r.since)
      return t.rvHealthIdle.replace('{time}', nearWhen(Date.parse(r.since), Date.now(), this.language.lang()));
    return {
      working: t.rvHealthWorking,
      waiting: t.rvHealthWaiting,
      stuck: t.qrStuck,
      idle: t.qrIdle,
      paused: t.rvHealthPaused,
      stopped: t.rvHealthStopped,
      unknown: t.qrUnknown,
    }[r.state];
  }

  protected detail(r: ControlRow): string {
    const about = this.about();
    const job = about ? null : this.reading.health()?.get(r.queue)?.job;
    const why = !r.ending ? r.why : r.state === 'stopped' ? this.t().qrEnding : this.t().qrFinishes;
    // F-185-T21: the agents panel's own lines say the job, with more of it.
    return [
      ...(job ? [jobText(job, this.t())] : []),
      ...(why ? [why] : []),
      ...(about ? [about.lines.get(r.queue) ?? about.unknown] : []),
    ].join('\n');
  }

  protected label(action: QueueButton, queue: number): string {
    return queueActionLabel(this.t(), action, queue);
  }

  /**
   * Pauses or resumes the queue; Stop asks first. The Stop button goes with a stopped queue: `back` finds what then
   * takes the focus, the row's Resume when left out.
   */
  act(queue: number, action: QueueButton, back?: () => HTMLElement | null): void {
    if (this.pending(queue)) return;
    if (action !== 'stop') return void this.send(queue, action);
    this.asked.set({ queue, back });
    this.asking.set(true);
  }

  protected async yes(): Promise<void> {
    // A second quick press: the first one took it.
    if (!this.asking()) return;
    const { queue, back } = this.asked();
    this.asking.set(false);
    await this.send(queue, 'stop');
    const resume = `[data-queue-row="${queue}"] [data-queue-button="hold"] button`;
    setTimeout(() => {
      if (document.activeElement === document.body)
        (back ? back() : this.host.nativeElement.querySelector<HTMLElement>(resume))?.focus();
    });
  }

  protected async send(queue: number, action: QueueControlAction): Promise<void> {
    await this.store.control(queue, action);
    this.reading.readSoon();
  }
}
