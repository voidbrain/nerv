import {
  Component,
  DestroyRef,
  ElementRef,
  computed,
  effect,
  inject,
  input,
  model,
  signal,
  viewChild,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { BxDialog, BxIconButton } from '@voidbrain/bricks/components';
import { BxStatusRow } from '@voidbrain/bricks/patterns';
import type { CodingJobSummary } from '../../src/coding-job-output.ts';
import { timeLeft } from '../../src/dates.ts';
import type { ServedQueueAgent } from '../../src/queue-agents.ts';
import { agentLabel, projectName, runningAgents } from '../../src/running-agents.ts';
import { ForecastStore } from './forecast-store.ts';
import { Language } from './language.ts';
import { QueueRows } from './queue-rows.ts';
import { Session } from './session.ts';
import { UsageReading } from './usage-reading.ts';

const EVERY_MS = 15_000;

/**
 * F-174-T07 (owner 2026-12-07, "dedicated (header?) panel with agents situation … buttons?"): every queue and agent in
 * one side panel, opened from the header's agents strip on every page: the Timeline's queue rows (F-221-T03), each
 * with its runner and model, step, time on it, the agent's last words and its provider's use; then the agents of no
 * queue, which NERV cannot pause from here. It reads the agents while it is open.
 */
@Component({
  selector: 'nerv-agents-panel',
  imports: [BxDialog, BxIconButton, BxStatusRow, QueueRows, RouterLink],
  template: `
    <bx-dialog side data-testid="agents-panel" [label]="t().qaTitle" [resizeLabel]="t().qaResize" [(open)]="open">
      @if (open()) {
        <div class="head">
          <h2 #title tabindex="-1">{{ t().qaTitle }}</h2>
          <bx-icon-button icon="close" size="sm" [label]="t().qaClose" (pressed)="open.set(false)" />
        </div>
        <nerv-queue-rows [about]="about()" />
        @if (others().length) {
          <h3>{{ t().qaOthers }}</h3>
          <ul>
            @for (a of others(); track a.id) {
              <li [attr.data-agent]="a.id">
                <bx-status-row [label]="a.name" [status]="t().rvHealthWorking" tone="ok" [detail]="a.detail" />
              </li>
            }
          </ul>
        }
        <p><a routerLink="/coding" (click)="open.set(false)">{{ t().raOpen }}</a></p>
      }
    </bx-dialog>
  `,
  styles: `
    :host {
      display: contents;
      --bx-dialog-bg: var(--panel);
      --bx-dialog-fg: var(--text);
      --bx-dialog-border: var(--border);
      --bx-text: var(--text);
      --bx-text-muted: var(--muted);
      --bx-border: var(--border);
      --bx-accent: var(--accent);
      --bx-surface-raised: var(--panel2);
      --bx-on-status: var(--brand-fg);
      --bx-ok: var(--ok);
      --bx-list-row-bg: var(--panel2);
      --bx-list-row-border: var(--border);
      --bx-list-row-detail: var(--muted);
    }
    .head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: var(--bx-space-2);
      margin-block-end: var(--bx-space-3);
    }
    h2,
    h3 {
      margin: 0;
      color: var(--text);
      font-size: 16px;
      letter-spacing: normal;
      text-transform: none;
    }
    h2:focus {
      outline: none;
    }
    h3 {
      margin-block: var(--bx-space-4) var(--bx-space-2);
      font-size: 14px;
    }
    ul {
      display: grid;
      gap: var(--bx-space-1);
      margin: 0;
      padding: 0;
      list-style: none;
    }
    /* A row's facts are a line each. */
    nerv-queue-rows,
    li {
      white-space: pre-line;
    }
    p {
      margin-block: var(--bx-space-4) 0;
    }
    a {
      color: var(--accent);
    }
  `,
})
export class AgentsPanel {
  readonly open = model(false);
  readonly jobs = input<readonly CodingJobSummary[]>([]);
  protected readonly t = inject(Language).t;
  private readonly session = inject(Session);
  private readonly store = inject(ForecastStore);
  private readonly usage = inject(UsageReading);
  private readonly title = viewChild<ElementRef<HTMLElement>>('title');
  /** Null until read, and when the last read failed. */
  private readonly agents = signal<readonly ServedQueueAgent[] | null>(null);
  private readonly now = signal(Date.now());

  /** What each queue's row says of its agent; a queue NERV said nothing of has an agent not known. */
  protected readonly about = computed(() => {
    const t = this.t();
    const lines = new Map<number, string>();
    for (const n of this.store.saved().nights ?? []) lines.set(n.queue, `${n.runner} · ${n.model}`);
    for (const a of this.agents() ?? []) {
      const agent = `${a.runner} · ${a.model ?? t.qaModelUnknown}`;
      const step = a.step?.split(':');
      const facts = step
        ? [
            [`${projectName(step[0]!)} ${step.slice(1).join(':')}`, ...this.since(a.started)].join(' · '),
            a.line ? `“${a.line}”` : t.qaNoLine,
          ]
        : [];
      lines.set(a.queue, [agent, ...facts, this.use(a.runner)].join('\n'));
    }
    return { lines, unknown: t.qaAgentUnknown };
  });

  /** The running agents that no queue runs. */
  protected readonly others = computed(() => {
    const ours = new Set((this.agents() ?? []).map((a) => a.jobId));
    const jobs = this.jobs().filter((j) => !ours.has(j.jobId));
    const started = new Map(jobs.map((j) => [j.jobId, j.started]));
    return runningAgents(jobs).map((a) => ({
      id: a.jobId,
      name: agentLabel(a),
      detail: [
        [a.agent, this.t().qaOutside, ...this.since(started.get(a.jobId) ?? null)].join(' · '),
        this.use(a.agent),
      ].join('\n'),
    }));
  });

  constructor() {
    effect((cleanup) => {
      if (!this.open()) return;
      void this.read();
      // Reading starts at the title, not at the sheet's edge.
      setTimeout(() => this.title()?.nativeElement.focus());
      const timer = setInterval(() => void this.read(), EVERY_MS);
      cleanup(() => clearInterval(timer));
    });
    inject(DestroyRef).onDestroy(() => this.open.set(false));
  }

  private async read(): Promise<void> {
    try {
      this.agents.set(((await this.session.request('queues/agents')) as { agents: ServedQueueAgent[] }).agents);
    } catch {
      this.agents.set(null);
    }
    this.now.set(Date.now());
  }

  /** "for 1h 12m"; nothing when the start is not known. */
  private since(started: string | null): string[] {
    return started
      ? [this.t().qaFor.replace('{t}', timeLeft(new Date(this.now()).toISOString(), Date.parse(started)))]
      : [];
  }

  /** "Claude: 5-hour session 40% used, week 27% used", from the header's reading of the providers. */
  private use(runner: string): string {
    const t = this.t();
    const view = this.usage.view();
    const name = runner.charAt(0).toUpperCase() + runner.slice(1);
    if (view?.state !== 'ready') return `${name}: ${t.qaUseUnknown}`;
    if (view.noLimit.some((n) => n.provider === runner && n.reason === 'local')) return `${name}: ${t.usNoQuota}`;
    const words: Record<string, string> = { S: t.usSession, W: t.usWeek, M: t.usMonth };
    const windows = (view.providers.find((p) => p.provider === runner)?.windows ?? [])
      .filter((w) => !w.stale)
      .map((w) => `${words[w.letter] ?? w.bucket} ${t.usUsed.replace('{n}', String(Math.round(w.usedPercent)))}`);
    return `${name}: ${windows.join(', ') || t.qaUseUnknown}`;
  }
}
