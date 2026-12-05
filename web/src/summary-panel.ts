import { Component, computed, inject, input, output, signal } from '@angular/core';
import type { RepoName } from '../../src/workshop-cards.ts';
import type { WorkGraphNode } from '../../src/live-index.ts';
import { summaryRows, type LiveIndexHealthView } from '../../src/workshop-health.ts';
import type { LiveIndexRunwayView } from '../../src/workshop-runway.ts';
import type { LiveIndexGapsView } from '../../src/workshop-gaps.ts';
import { Language } from './language.ts';
import { Session } from './session.ts';

/**
 * F-166-T02: the Workshop's Summary tab: per project its harness version, last audit, open steps (yours among them)
 * and agent runway, then each periodic review with its last run and its next, overdue ones said in words. Data only
 * from the live index (`project_health`, `runway`, `work_graph`).
 */
/** The document's headings go under the card's h3 title (h1 becomes h4, deeper ones h5 and h6), so heading order holds. */
const underCard = (html: string): string =>
  html.replace(/<(\/?)h([1-6])\b/g, (_, slash: string, n: string) => `<${slash}h${Math.min(6, Number(n) + 3)}`);

@Component({
  selector: 'nerv-summary-panel',
  template: `
    <section class="summary" data-testid="li-summary" [attr.aria-label]="t().liTabSummary">
      @switch (view()?.state) {
        @case (undefined) {
          <p class="meta">{{ t().wgLoading }}</p>
        }
        @case ('not-set-up') {
          <p class="meta">{{ t().liNotSetUp }}</p>
          <pre><code>{{ commands() }}</code></pre>
        }
        @case ('failed') {
          <p class="warn">{{ t().liFailed }} {{ reason() }}</p>
        }
      }
      @for (r of rows(); track r.repo) {
        <article class="project" data-testid="li-summary-project" [attr.data-repo]="r.repo">
          <h3 class="name">{{ r.emoji ? r.emoji + ' ' : '' }}{{ r.label }}</h3>
          <dl class="numbers">
            <div>
              <dt>{{ t().smOpenSteps }}</dt>
              <dd>{{ r.openSteps }} ({{ r.ownerSteps }} {{ t().smOwnerSteps }})</dd>
            </div>
            <div>
              <dt>{{ t().smRunway }}</dt>
              <dd>{{ r.agentHours === null ? '–' : (r.atLeast ? t().wgAtLeast + ' ' : '') + r.agentHours + ' h' }}</dd>
            </div>
            <div>
              <dt>{{ t().smHarness }}</dt>
              <dd>{{ r.harnessVersion ?? '–' }}</dd>
            </div>
            <div>
              <dt>{{ t().smLastAudit }}</dt>
              <dd>{{ r.lastAudit ?? t().smNever }}</dd>
            </div>
          </dl>
          @if (r.reviews.length) {
            <ul class="reviews" [attr.aria-label]="t().smReviews">
              @for (v of r.reviews; track v.kind) {
                <li [class.overdue]="v.overdue" data-testid="li-summary-review">
                  <span class="kind">{{ kindName(v.kind) }}</span>
                  <span>{{ t().smLast }} {{ v.last ?? t().smNever }}</span>
                  @if (v.due) {
                    <span>{{ t().smNext }} {{ v.due }}</span>
                  }
                  @if (v.overdue) {
                    <span class="flag">{{ t().smOverdue }}</span>
                  }
                  @if (v.result?.endsWith('.md')) {
                    <button
                      type="button"
                      class="open"
                      data-testid="li-summary-open-result"
                      [attr.aria-label]="t().smOpenResult + ' · ' + kindName(v.kind) + ' · ' + r.label"
                      (click)="openResult(r.repo, v.result!)"
                    >
                      {{ t().smOpenResult }}
                    </button>
                  }
                </li>
              }
            </ul>
          } @else {
            <p class="meta">{{ t().smNoReviews }}</p>
          }
          @if (shown(); as d) {
            @if (d.repo === r.repo) {
              <section class="doc" data-testid="li-summary-doc" [attr.aria-label]="d.file">
                <div class="doc-head">
                  <span class="meta">{{ d.file }}</span>
                  <button type="button" class="open" data-testid="li-summary-doc-close" (click)="shown.set(null)">
                    {{ t().smCloseResult }}
                  </button>
                </div>
                @if (d.html) {
                  <div class="doc-body" [innerHTML]="d.html"></div>
                } @else {
                  <p class="meta" role="status">{{ d.note }}</p>
                }
              </section>
            }
          }
        </article>
      }
    </section>
    <section class="gaps" data-testid="li-summary-gaps" aria-labelledby="li-summary-gaps-title">
      <h3 id="li-summary-gaps-title" class="name">{{ t().smGaps }}</h3>
      @switch (gaps()?.state) {
        @case (undefined) {
          <p class="meta">{{ t().wgLoading }}</p>
        }
        @case ('not-set-up') {
          <p class="meta">{{ t().liNotSetUp }}</p>
          <pre><code>{{ gapCommands() }}</code></pre>
        }
        @case ('failed') {
          <p class="warn">{{ t().liFailed }} {{ gapReason() }}</p>
        }
      }
      @if (gapRows(); as list) {
        @if (list.length) {
          <ul class="gap-list">
            @for (g of list; track g.kind + g.where) {
              <li class="gap" data-testid="li-summary-gap">
                <div class="gap-head">
                  <strong>{{ g.kind }}</strong>
                  @if (g.where.includes(':')) {
                    <button type="button" class="open" data-testid="li-summary-gap-where" (click)="open.emit(g.where)">
                      {{ g.where }}
                    </button>
                  } @else {
                    <span>{{ g.where }}</span>
                  }
                  <span class="meta">{{ g.owner }}</span>
                </div>
                <p class="meta">{{ g.evidence }}</p>
                <p><span class="meta">{{ t().smProposal }}:</span> {{ g.proposal }}</p>
              </li>
            }
          </ul>
        } @else if (gaps()?.state === 'ready') {
          <p class="meta">{{ t().smNoGaps }}</p>
        }
      }
    </section>
  `,
  styles: `
    :host {
      display: block;
      min-width: 0;
    }
    .summary {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(min(100%, 280px), 1fr));
      gap: 12px;
      min-width: 0;
      overflow-wrap: anywhere;
    }
    .project {
      display: grid;
      gap: 6px;
      padding: 8px 10px;
      border: 1px solid var(--border);
      border-radius: 4px;
      background: var(--panel2);
      min-width: 0;
    }
    .name {
      margin: 0;
      font-size: 1rem;
      color: var(--text);
    }
    .numbers {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 4px 12px;
      margin: 0;
    }
    dt,
    .meta {
      font-size: 0.8rem;
      color: var(--muted);
    }
    dd {
      margin: 0;
      color: var(--text);
      font-weight: 600;
    }
    .reviews {
      list-style: none;
      margin: 0;
      padding: 0;
      display: grid;
      gap: 2px;
      font-size: 0.85rem;
      color: var(--muted);
    }
    .reviews li {
      display: flex;
      flex-wrap: wrap;
      gap: 2px 8px;
    }
    .kind {
      color: var(--text);
      min-width: 7em;
    }
    .gaps {
      display: grid;
      gap: 6px;
      margin-top: 12px;
      min-width: 0;
      overflow-wrap: anywhere;
    }
    .gap-list {
      list-style: none;
      margin: 0;
      padding: 0;
      display: grid;
      gap: 6px;
    }
    .gap {
      padding: 6px 10px;
      border: 1px solid var(--border);
      border-radius: 4px;
      background: var(--panel2);
      color: var(--text);
      font-size: 0.85rem;
    }
    .gap p {
      margin: 2px 0 0;
    }
    .gap-head {
      display: flex;
      flex-wrap: wrap;
      gap: 2px 8px;
      align-items: baseline;
    }
    .open {
      font: inherit;
      font-size: 0.8rem;
      color: var(--accent);
      background: none;
      border: 1px solid var(--border);
      border-radius: 4px;
      padding: 0 6px;
      min-height: 24px;
      cursor: pointer;
    }
    .doc {
      display: grid;
      gap: 4px;
      border-top: 1px solid var(--border);
      padding-top: 6px;
      min-width: 0;
    }
    .doc-head {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      gap: 4px 8px;
      align-items: center;
    }
    .doc-body {
      max-height: 60vh;
      overflow: auto;
      color: var(--text);
      font-size: 0.85rem;
    }
    .overdue .flag,
    .warn {
      color: var(--warn);
      font-weight: 600;
    }
  `,
})
export class SummaryPanel {
  readonly view = input<LiveIndexHealthView | null>(null);
  readonly runway = input<LiveIndexRunwayView | null>(null);
  readonly nodes = input<readonly WorkGraphNode[]>([]);
  readonly repos = input<readonly RepoName[]>([]);
  /** F-166-T05: the coordinator's gap review; a gap's record or step opens in the Workshop's task panel. */
  readonly gaps = input<LiveIndexGapsView | null>(null);
  readonly open = output<string>();

  protected readonly t = inject(Language).t;
  private readonly session = inject(Session);
  /** F-166-T06: the review result open on a project's card, rendered by the service from that repository. */
  protected readonly shown = signal<{ repo: string; file: string; html: string; note: string } | null>(null);

  protected async openResult(repo: string, file: string): Promise<void> {
    this.shown.set({ repo, file, html: '', note: this.t().wgDocLoading });
    try {
      const r = (await this.session.request(`live-index/doc?${new URLSearchParams({ repo, file }).toString()}`)) as
        { state: 'ready'; html: string } | { state: 'missing'; reason: string };
      if (this.shown()?.file !== file) return;
      this.shown.set(
        r.state === 'ready'
          ? { repo, file, html: underCard(r.html), note: '' }
          : { repo, file, html: '', note: `${this.t().wgDocMissing} ${r.reason}` },
      );
    } catch (e) {
      if (this.shown()?.file === file)
        this.shown.set({
          repo,
          file,
          html: '',
          note: `${this.t().wgDocMissing} ${e instanceof Error ? e.message : ''}`,
        });
    }
  }
  protected readonly rows = computed(() => {
    const v = this.view();
    if (v?.state !== 'ready') return [];
    const r = this.runway();
    return summaryRows(v.projects, r?.state === 'ready' ? r.runway : [], this.nodes(), this.repos());
  });
  protected readonly gapRows = computed(() => {
    const v = this.gaps();
    if (v?.state !== 'ready') return null;
    const names = new Map(this.repos().map((r) => [r.id, (r.emoji ? r.emoji + ' ' : '') + r.label]));
    return v.gaps.map((g) => ({ ...g, owner: names.get(g.repo) ?? g.repo }));
  });
  protected readonly gapCommands = computed(() => {
    const v = this.gaps();
    return v?.state === 'not-set-up' ? v.commands.join('\n') : '';
  });
  protected readonly gapReason = computed(() => {
    const v = this.gaps();
    return v?.state === 'failed' ? v.reason : '';
  });
  protected readonly commands = computed(() => {
    const v = this.view();
    return v?.state === 'not-set-up' ? v.commands.join('\n') : '';
  });
  protected readonly reason = computed(() => {
    const v = this.view();
    return v?.state === 'failed' ? v.reason : '';
  });
  private readonly kinds = computed(
    () =>
      new Map(
        this.t()
          .smKinds.split('|')
          .map((p) => p.split(':') as [string, string]),
      ),
  );

  protected kindName(kind: string): string {
    return this.kinds().get(kind) ?? kind;
  }
}
