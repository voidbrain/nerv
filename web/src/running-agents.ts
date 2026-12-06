import { Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { CodingJobSummary } from '../../src/coding-job-output.ts';
import { runningAgents } from '../../src/running-agents.ts';
import { Language } from './language.ts';
import { Session } from './session.ts';

/** A job starts or ends within a minute of being asked for; half a minute keeps the strip current. */
const EVERY_MS = 30_000;

/**
 * F-170-T07 (owner 2026-12-05: "planned agents status bar? just in code page or in workshop too?", "yes"): on the
 * header line of every page, next to the usage rings, the running agents, project and step each ("● 2 agents: NERV
 * F-164-T53 · Harness F-119-T12"); a click opens the coding jobs on /full; nothing shows when none runs.
 */
@Component({
  selector: 'nerv-running-agents',
  imports: [RouterLink],
  template: `
    @if (agents().length) {
      <p class="agents" data-testid="running-agents">
        <a routerLink="/full" fragment="coding-jobs" [title]="t().raOpen"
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
  `,
})
export class RunningAgents {
  private readonly session = inject(Session);
  protected readonly t = inject(Language).t;
  private readonly jobs = signal<readonly CodingJobSummary[]>([]);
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
    } catch {
      /* No job list: the strip shows nothing. */
    }
  }
}
