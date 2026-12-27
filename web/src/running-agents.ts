import { Component, DestroyRef, booleanAttribute, computed, inject, input, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { BxButton } from '@voidbrain/bricks/components';
import type { CodingJobSummary } from '../../src/coding-job-output.ts';
import { controlRows } from '../../src/queue-rows.ts';
import { agentLabel, jobCounts, runningAgents } from '../../src/running-agents.ts';
import { AgentsPanel } from './agents-panel.ts';
import { ForecastStore } from './forecast-store.ts';
import { Language } from './language.ts';
import { QueueHealthReading } from './queue-health.ts';
import { Session } from './session.ts';
import { Panel } from './ui.ts';

/** A job starts or ends within a minute of being asked for; half a minute keeps the strip current. */
const EVERY_MS = 30_000;

/**
 * F-170-T07 (owner 2026-12-05: "planned agents status bar? just in code page or in workshop too?", "yes"): on the
 * header line of every page, next to the usage rings, the running agents, project and step each ("● 2 agents: NERV
 * F-164-T53 · Harness F-119-T12"); a press opens the agents panel (F-174-T07), and a stuck queue marks it. With none running it
 * reads "Agents", the way to the queues, or shows nothing where NERV has none.
 * With `lines`, the Dashboard's Coding panel (F-174-T11, web-terminals.md section 1): one line per running job
 * (project and step, agent, state), each a link to /coding, where the job list and the job view are; over them, how many
 * run, wait and failed (F-216-T05).
 */
@Component({
  selector: 'nerv-running-agents',
  imports: [AgentsPanel, BxButton, RouterLink, Panel],
  template: `
    @if (lines()) {
      <nerv-panel [heading]="t().cjTitle" headingId="dash-coding-lines">
        @if (summary(); as words) {
          <p class="summary"><a routerLink="/coding" data-testid="cj-summary">{{ words }}</a></p>
        }
        <ul class="lines">
          @for (a of agents(); track a.jobId) {
            <li>
              <a routerLink="/coding" data-testid="cj-line"
                >{{ label(a) }} · {{ a.agent }} · {{ t().cjRunning }}</a
              >
            </li>
          } @empty {
            <!-- Only a list that was read says none runs; before it, or while it fails, the link alone. -->
            <li [class.empty]="loaded()">
              @if (loaded()) {
                {{ t().cjNoneRunning }}
              }
              <a routerLink="/coding">{{ t().raOpen }}</a>
            </li>
          }
        </ul>
      </nerv-panel>
    } @else if (agents().length || store.controlsRead()) {
      <div class="agents" data-testid="running-agents">
        <bx-button variant="ghost" size="sm" [expanded]="open()" (pressed)="open.set(!open())">
          @if (agents().length) {
            <span><span class="dot" aria-hidden="true">●</span> {{ text() }}</span>
          } @else {
            {{ t().raNone }}
          }
          @if (stuck(); as words) {
            <span class="stuck"><span aria-hidden="true">⚠</span> {{ words }}</span>
          }
        </bx-button>
        <nerv-agents-panel [(open)]="open" [jobs]="jobs()" />
      </div>
    }
  `,
  styles: `
    .agents {
      font-size: 12px;
      min-width: 0;
      overflow-wrap: anywhere;
      --bx-text: var(--bar-fg, var(--text));
      --bx-border: var(--border);
      --bx-accent: var(--accent);
    }
    /* On its own ground, so it reads on Eva's band too. */
    .stuck {
      padding: 0 6px;
      border-radius: 4px;
      background: var(--panel);
      color: var(--danger);
      white-space: nowrap;
    }
    a {
      color: var(--text);
    }
    a:hover,
    a:focus-visible {
      color: var(--accent);
    }
    .dot {
      color: var(--ok);
    }
    .lines {
      list-style: none;
      margin: 0;
      padding: 0;
      display: grid;
      gap: 4px;
      font-size: 14px;
    }
    .summary {
      margin: 0 0 8px;
      font-size: 14px;
    }
    .summary a,
    .lines a {
      color: var(--accent);
      overflow-wrap: anywhere;
    }
    .empty {
      color: var(--muted);
      font-size: 12px;
    }
  `,
})
export class RunningAgents {
  private readonly session = inject(Session);
  protected readonly t = inject(Language).t;
  /** F-174-T11: the Dashboard's panel, one line per running job, instead of the header strip. */
  readonly lines = input(false, { transform: booleanAttribute });
  protected readonly store = inject(ForecastStore);
  private readonly reading = inject(QueueHealthReading);
  protected readonly open = signal(false);
  protected readonly jobs = signal<readonly CodingJobSummary[]>([]);
  /** The last read of the job list succeeded. */
  protected readonly loaded = signal(false);
  protected readonly agents = computed(() => runningAgents(this.jobs()));
  protected readonly label = agentLabel;
  /** "1 queue stuck"; nothing when none is, or when that was not read. */
  protected readonly stuck = computed(() => {
    const rows = controlRows(this.store.saved(), this.store.controls(), this.reading.health());
    const n = rows.filter((r) => r.state === 'stuck').length;
    return n && (n === 1 ? this.t().raStuckOne : this.t().raStuckMany).replace('{n}', String(n));
  });
  /** "2 jobs running · 1 waiting · 1 failed in the last day"; a count of none is not said. */
  protected readonly summary = computed(() => {
    const t = this.t();
    const { running, waiting, failed } = jobCounts(this.jobs(), Date.now());
    return [
      [running, t.cjCountRunning] as const,
      [waiting, t.cjCountWaiting] as const,
      [failed, t.cjCountFailed] as const,
    ]
      .filter(([n]) => n)
      .map(([n, words]) => words.split('|')[n === 1 ? 0 : 1]!.replace('{n}', String(n)))
      .join(' · ');
  });
  protected readonly text = computed(() => {
    const a = this.agents();
    const count = (a.length === 1 ? this.t().raOne : this.t().raMany).replace('{n}', String(a.length));
    return `${count}: ${a.map(agentLabel).join(' · ')}`;
  });

  constructor() {
    void this.load();
    const timer = setInterval(() => void this.load(), EVERY_MS);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }

  private async load(): Promise<void> {
    try {
      this.jobs.set(((await this.session.request('coding/jobs')) as { jobs: CodingJobSummary[] }).jobs);
      this.loaded.set(true);
    } catch {
      /* The last list stays; the panel no longer says none runs. */
      this.loaded.set(false);
    }
  }
}
