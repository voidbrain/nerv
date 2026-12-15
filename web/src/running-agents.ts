import { Component, DestroyRef, booleanAttribute, computed, inject, input, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { CodingJobSummary } from '../../src/coding-job-output.ts';
import { runningAgents } from '../../src/running-agents.ts';
import { Language } from './language.ts';
import { Session } from './session.ts';
import { Panel } from './ui.ts';

/** A job starts or ends within a minute of being asked for; half a minute keeps the strip current. */
const EVERY_MS = 30_000;

/**
 * F-170-T07 (owner 2026-12-05: "planned agents status bar? just in code page or in workshop too?", "yes"): on the
 * header line of every page, next to the usage rings, the running agents, project and step each ("● 2 agents: NERV
 * F-164-T53 · Harness F-119-T12"); a click opens the coding jobs on /coding (F-174-T11); nothing shows when none runs.
 * With `lines`, the Dashboard's Coding panel (F-174-T11, web-terminals.md section 1): one line per running job
 * (project and step, agent, state), each a link to /coding, where the job list and the job view are.
 */
@Component({
  selector: 'nerv-running-agents',
  imports: [RouterLink, Panel],
  template: `
    @if (lines()) {
      <nerv-panel [heading]="t().cjTitle" headingId="dash-coding-lines">
        <ul class="lines">
          @for (a of agents(); track a.jobId) {
            <li>
              <a routerLink="/coding" data-testid="cj-line"
                >{{ a.step ? a.project + ' ' + a.step : a.project }} · {{ a.agent }} · {{ t().cjRunning }}</a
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
    } @else if (agents().length) {
      <p class="agents" data-testid="running-agents">
        <a routerLink="/coding" [title]="t().raOpen"
          ><span class="dot" aria-hidden="true">●</span> {{ text() }}</a
        >
      </p>
    }
  `,
  styles: `
    .agents {
      margin: 0;
      font-size: 12px;
      min-width: 0;
      overflow-wrap: anywhere;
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
  private readonly jobs = signal<readonly CodingJobSummary[]>([]);
  /** The last read of the job list succeeded. */
  protected readonly loaded = signal(false);
  protected readonly agents = computed(() => runningAgents(this.jobs()));
  protected readonly text = computed(() => {
    const a = this.agents();
    const count = (a.length === 1 ? this.t().raOne : this.t().raMany).replace('{n}', String(a.length));
    return `${count}: ${a.map((x) => (x.step ? `${x.project} ${x.step}` : x.project)).join(' · ')}`;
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
