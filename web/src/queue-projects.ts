import { Component, computed, inject, input, signal } from '@angular/core';
import { BxCheckbox, BxFormField, BxSelect, type SelectOption } from '@voidbrain/bricks/components';
import { freeProjects, projectTakes } from '../../src/queue-projects.ts';
import { repoMark, type RepoName } from '../../src/workshop-cards.ts';
import { ForecastStore } from './forecast-store.ts';
import { Language } from './language.ts';

/** A queue's projects in its row: "only Alpha, Beta". */
export const onlyProjects = (projects: readonly string[], repos: readonly RepoName[], t: { qpOnly: string }): string =>
  t.qpOnly.replace('{projects}', projects.map((r) => repoMark(repos, r).name).join(', '));

/**
 * F-185-T78: what a queue takes: the order of every project, the projects chosen, or all that nobody works on, which
 * are named before the Save. Under the choice, what it takes now and what it leaves out. In + Queue and in the menu.
 */
@Component({
  selector: 'nerv-queue-projects',
  imports: [BxCheckbox, BxFormField, BxSelect],
  template: `
    <bx-form-field [label]="t().qpWhat">
      <bx-select data-testid="qp-what" [options]="options()" [(value)]="mode" />
    </bx-form-field>
    @if (mode() !== 'all') {
      @if (!read()) {
        <p class="note" role="status">{{ t().qpReading }}</p>
      } @else if (mode() === 'some') {
        <div class="projects" role="group" data-testid="qp-projects" [attr.aria-label]="t().qpProjects">
          @for (p of takes(); track p.repo) {
            <bx-checkbox size="sm" [checked]="picked().has(p.repo)" (checkedChange)="pick(p.repo, $event)"
              >{{ name(p.repo) }} <span class="note">{{ t().qpNow.replace('{n}', '' + p.takes) }}</span></bx-checkbox
            >
          }
        </div>
      } @else {
        <p class="note" data-testid="qp-found">{{ found() }}</p>
      }
      <p class="note" data-testid="qp-takes" aria-live="polite">{{ told() }}</p>
    }
  `,
  styles: `
    /* Its fields are the form's own rows. */
    :host {
      display: contents;
    }
    .projects {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(9rem, 1fr));
      gap: var(--bx-space-2);
    }
    .note {
      margin: 0;
      color: var(--muted);
    }
    .note:empty {
      display: none;
    }
  `,
})
export class QueueProjects {
  /** The queue that is changed: its own steps do not make a project busy. Null: a new queue. */
  readonly own = input<number | null>(null);
  private readonly language = inject(Language);
  private readonly store = inject(ForecastStore);
  protected readonly t = this.language.t;
  protected readonly mode = signal<'all' | 'some' | 'free'>('all');
  protected readonly picked = signal<ReadonlySet<string>>(new Set());
  /** The queue's projects as saved: each has its box, also with nothing to start now. */
  private readonly saved = signal<readonly string[]>([]);
  protected readonly options = computed<SelectOption[]>(() => [
    { value: 'all', label: this.t().qpAll },
    { value: 'some', label: this.t().qpSome },
    { value: 'free', label: this.t().qpFree },
  ]);

  private readonly nodes = computed(() => this.store.measured()?.nodes ?? []);
  /** The work is known, and for the projects nobody works on who is at work too. */
  protected readonly read = computed(
    () =>
      this.store.measured() !== null && (this.mode() !== 'free' || (this.store.jobsRead() && this.store.batchesRead())),
  );
  protected readonly takes = computed(() => projectTakes(this.nodes(), new Date(), this.saved()));
  private readonly free = computed(() =>
    freeProjects(
      this.nodes(),
      {
        held: this.store
          .batches()
          .filter((b) => b.queue !== this.own())
          .flatMap((b) => b.steps.filter((s) => s.state === 'open').map((s) => s.step)),
        jobs: this.store
          .jobs()
          .filter((j) => j.state === 'running')
          .map((j) => j.repoId),
      },
      new Date(),
    ),
  );
  /** The projects as chosen now, in the order of their names. */
  private readonly chosen = computed(() =>
    this.mode() === 'free'
      ? this.free()
      : this.takes()
          .map((p) => p.repo)
          .filter((r) => this.picked().has(r)),
  );
  protected readonly found = computed(() => {
    const list = this.free();
    return list.length ? this.t().qpFound.replace('{list}', list.map((r) => this.name(r)).join(', ')) : this.t().qpNone;
  });
  protected readonly told = computed(() => {
    const t = this.t();
    const of = this.takes().filter((p) => this.chosen().includes(p.repo));
    if (!of.length) return '';
    const sum = (k: 'takes' | 'big' | 'owner' | 'waits') => of.reduce((n, p) => n + p[k], 0);
    const takes = sum('takes');
    const left = (
      [
        [t.qpWaits, sum('waits')],
        [t.qpBig, sum('big')],
        [t.qpOwner, sum('owner')],
      ] as const
    )
      .filter(([, n]) => n)
      .map(([words, n]) => words.replace('{n}', String(n)));
    return [
      takes === 1 ? t.qpTakesOne : t.qpTakes.replace('{n}', String(takes)),
      ...(left.length ? [t.qpLeft.replace('{list}', left.join(', '))] : []),
    ].join(' ');
  });

  protected name(repo: string): string {
    return repoMark(this.store.repos(), repo).name;
  }

  protected pick(repo: string, on: boolean): void {
    const next = new Set(this.picked());
    if (on) next.add(repo);
    else next.delete(repo);
    this.picked.set(next);
  }

  /** Shows a queue's projects as they are now. */
  show(projects: readonly string[] | undefined): void {
    this.mode.set(projects ? 'some' : 'all');
    this.picked.set(new Set(projects));
    this.saved.set(projects ?? []);
  }

  /** The projects chosen; none chosen yet is an empty list, which the save refuses; undefined: every project. */
  projects(): string[] | undefined {
    return this.mode() === 'all' ? undefined : this.read() ? this.chosen() : [];
  }
}
