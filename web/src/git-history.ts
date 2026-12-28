import { Component, ElementRef, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { BxButton, BxGitGraph, BxSelect } from '@voidbrain/bricks/components';
import type { CodingJobSummary } from '../../src/coding-job-output.ts';
import type { GitHistory } from '../../src/git-history.ts';
import { commitSides, graphCommits, historyNotes, type HistoryMarks } from '../../src/history-view.ts';
import type { LandingZoneView } from '../../src/landing-zone.ts';
import { CompareView } from './compare-view.ts';
import { GIT_HISTORY_WORDS } from './git-history-words.ts';
import { Language } from './language.ts';
import { RequestError, Session } from './session.ts';

/** From this width, in px, it starts with every branch, whose lanes need room. */
const WIDE = 720;

/**
 * F-174-T08: the commits of a project in lanes, with its branches, worktrees, open PRs and running jobs, and below them
 * what the chosen commit changed, in the comparison's own view. It only reads.
 */
@Component({
  selector: 'nerv-git-history',
  imports: [BxButton, BxGitGraph, BxSelect, CompareView],
  template: `
    <div class="bar">
      <bx-select data-testid="gh-show" [ariaLabel]="w().show" [options]="shows()" [value]="show()" (valueChange)="choose($event)" />
    </div>
    <p class="meta" role="status" data-testid="gh-said">{{ said() }}</p>
    @if (failed() !== null) {
      <bx-button size="sm" variant="secondary" data-testid="gh-again" (pressed)="read()">{{ w().again }}</bx-button>
    }
    @if (history(); as h) {
      @for (note of notes(); track note) {
        <p class="meta">{{ note }}</p>
      }
      @if (h.more && limit() === 500) {
        <bx-button size="sm" variant="secondary" data-testid="gh-older" (pressed)="limit.set(2000)">{{ w().older }}</bx-button>
      }
      @if (h.commits.length) {
        <bx-git-graph [label]="w().graph" [labels]="labels()" [commits]="commits()" [style.block-size.px]="height()" [(selected)]="selected" />
        @if (commit(); as c) {
          <h3 data-testid="gh-commit">{{ c.subject }}</h3>
          @if (c.names.length) {
            <p class="meta" data-testid="gh-names">{{ c.names.join(', ') }}</p>
          }
          @if (c.parents.length > 1) {
            <p class="meta">{{ w().merge }}</p>
          }
          <nerv-compare-view [fixed]="sides()" />
        } @else {
          <p class="meta" data-testid="gh-pick">{{ w().pick }}</p>
        }
      }
    }
  `,
  styles: `
    :host {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      justify-items: start;
      gap: 8px;
      padding: 0 8px 8px;
    }
    .bar {
      display: flex;
      max-width: 100%;
    }
    bx-git-graph {
      justify-self: stretch;
    }
    nerv-compare-view {
      justify-self: stretch;
    }
    p,
    h3 {
      margin: 0;
      font-size: inherit;
      overflow-wrap: anywhere;
    }
    .meta {
      color: var(--muted);
    }
    .meta:empty {
      display: none;
    }
  `,
})
export class GitHistoryView {
  private readonly session = inject(Session);
  private readonly lang = inject(Language).lang;
  protected readonly w = computed(() => GIT_HISTORY_WORDS[this.lang()]);
  /** The project's id, or `<id>/<worktree>`. */
  readonly place = input.required<string>();
  /** Whether the place is the project's own checkout. */
  readonly primary = input.required<boolean>();
  /** The branch of the place. */
  readonly branch = input.required<string | null>();
  /** Read again when it changes. */
  readonly fresh = input(0);

  protected readonly show = signal<'all' | 'own'>(
    inject<ElementRef<HTMLElement>>(ElementRef).nativeElement.ownerDocument.documentElement.clientWidth >= WIDE
      ? 'all'
      : 'own',
  );
  protected readonly limit = signal<500 | 2000>(500);
  protected readonly history = signal<GitHistory | null>(null);
  protected readonly failed = signal<number | null>(null);
  private readonly busy = signal(false);
  private readonly marks = signal<HistoryMarks>({ jobs: [], prs: [] });
  private readonly prsFailed = signal(false);
  protected readonly selected = signal<string | null>(null);
  /** Only the last reading asked for counts. */
  private reading = 0;

  protected readonly shows = computed(() => [
    { value: 'all', label: this.w().all },
    { value: 'own', label: this.w().own },
  ]);
  protected readonly labels = computed(() => ({ branch: this.w().branch, head: this.w().open, tag: '' }));
  protected readonly commits = computed(() => {
    const h = this.history();
    return h ? graphCommits(h, this.marks(), this.branch(), this.lang()) : [];
  });
  /** As high as its rows and a scroll bar, up to about eleven of them. */
  protected readonly height = computed(() => Math.min(320, this.commits().length * 28 + 20));
  protected readonly commit = computed(() => this.commits().find((c) => c.hash === this.selected()));
  protected readonly sides = computed(
    () => {
      const h = this.history();
      return h && commitSides(h, this.selected());
    },
    // The same commit read again is no new comparison.
    { equal: (a, b) => a?.repo === b?.repo && a?.from === b?.from && a?.to === b?.to },
  );
  protected readonly notes = computed(() => {
    const h = this.history();
    return [...(h ? historyNotes(h, this.lang()) : []), ...(this.prsFailed() ? [this.w().prsFailed] : [])];
  });
  protected readonly said = computed(() => {
    const [w, failed] = [this.w(), this.failed()];
    if (this.busy()) return w.reading;
    if (failed !== null) return failed === 503 ? w.busy : failed === 504 ? w.slow : w.failed;
    return this.history()?.commits.length === 0 ? w.none : '';
  });

  constructor() {
    effect(() => {
      this.place();
      this.primary();
      this.show();
      this.limit();
      this.fresh();
      untracked(() => void this.read());
    });
  }

  protected choose(show: string): void {
    this.limit.set(500);
    this.show.set(show as 'all' | 'own');
  }

  protected async read(): Promise<void> {
    const mine = ++this.reading;
    const place = this.place();
    const cut = place.lastIndexOf('/');
    const repo = this.primary() ? place : place.slice(0, cut);
    const own = this.primary() ? 'checkout' : `worktree:${place.slice(cut + 1)}`;
    this.failed.set(null);
    this.busy.set(true);
    if (repo !== this.history()?.repo) this.history.set(null);
    try {
      const show = this.show() === 'all' ? 'all' : own;
      const query = new URLSearchParams({ repo, show, limit: String(this.limit()) });
      const got = (await this.session.request(`coding/compare/history?${query}`)) as GitHistory;
      if (mine !== this.reading) return;
      this.history.set(got);
      void this.readMarks(mine);
    } catch (e) {
      if (mine !== this.reading) return;
      this.history.set(null);
      this.failed.set(e instanceof RequestError ? e.status : 0);
    } finally {
      if (mine === this.reading) this.busy.set(false);
    }
  }

  /** After the graph is drawn: GitHub's lists can take a while. */
  private async readMarks(mine: number): Promise<void> {
    const [jobs, zone] = await Promise.all([
      this.session.request('coding/jobs').catch(() => null) as Promise<{ jobs: CodingJobSummary[] } | null>,
      this.session.request('landing-zone').catch(() => null) as Promise<LandingZoneView | null>,
    ]);
    if (mine !== this.reading) return;
    this.prsFailed.set(zone?.state !== 'ready');
    this.marks.set({ jobs: jobs?.jobs ?? [], prs: (zone?.state === 'ready' && zone.branches) || [] });
  }
}
