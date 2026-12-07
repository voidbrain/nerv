import { Component, computed, inject, signal } from '@angular/core';
import { expiresIn, needCards, type NeedCard } from '../../src/needs-view.ts';
import { Language } from './language.ts';
import { LiveFeed } from './live-feed.ts';
import { Session } from './session.ts';
import { Panel } from './ui.ts';

type Decision = 'approve' | 'reject' | 'edit' | 'use-fix';

/**
 * F-130-T05: Misato's apartment on /full: each card that needs the owner, with its action, Sync Ratio, the MAGI votes,
 * why it stopped and when it expires; several facts of one sortie make one memory card. A decision posts to
 * /api/approvals/:id (the service applies its Scrolls) and the feed re-reads. Keys as on the old page: a approves, r
 * rejects, each pressed twice (the focused card, else the first); any other key disarms.
 */
@Component({
  selector: 'nerv-needs-panel',
  imports: [Panel],
  host: { '(document:keydown)': 'key($event)' },
  template: `
    <nerv-panel [heading]="t().ndTitle" headingId="dash-needs" id="needs">
      <span panel-meta class="meta">{{ cards().length }}</span>
      @for (c of cards(); track c.id) {
        <article class="card" [attr.data-card]="c.id" [attr.data-pattern]="c.pattern" [class.armed]="armed()?.id === c.id" tabindex="-1">
          <p class="row">
            <b class="what">{{ c.kind === 'memory' ? t().ndRemember : c.tool }}</b>
            <span class="badge">{{ t().ndPattern }} {{ c.pattern }}</span>
          </p>
          <p class="meta">{{ c.sortie }} · {{ c.sortieTitle }}</p>
          @if (c.kind === 'single') {
            <pre class="args">{{ c.args }}</pre>
            @if (c.fix) {
              <p class="small">
                {{ t().ndFix }} <strong>{{ c.fix }}</strong>
                <button type="button" class="btn" [disabled]="busy()" (click)="decide([c.id], 'use-fix')">{{ t().ndUseFix }}</button>
              </p>
            }
            <dl class="kv">
              <dt>{{ t().ndEffect }}</dt>
              <dd>{{ c.effect }}</dd>
              @if (c.sync; as s) {
                <dt>{{ t().ndSync }}</dt>
                <dd><b [class.ok]="s.ok" [class.warn]="!s.ok">{{ s.value }}%</b> = {{ s.formula }}</dd>
              }
            </dl>
            <p class="verdicts">
              @for (v of c.verdicts; track v.label) {
                <span class="chip" [attr.data-vote]="v.vote" [attr.title]="v.reason">{{ v.label }} {{ v.mark }}</span>
              }
            </p>
          } @else {
            <ul class="facts">
              @for (f of c.facts; track f.id) {
                <li>
                  <span>{{ f.text }}@if (f.fix) { · {{ t().ndFix }} <strong>{{ f.fix }}</strong>}</span>
                  <span class="acts">
                    @if (f.fix) {
                      <button type="button" class="btn" [disabled]="busy()" (click)="decide([f.id], 'use-fix')">{{ t().ndUseFix }}</button>
                    }
                    <button type="button" class="btn" [disabled]="busy()" [attr.aria-label]="t().ndEdit + ': ' + f.text" (click)="decide([f.id], 'edit')">{{ t().ndEdit }}</button>
                    <button type="button" class="btn danger" [disabled]="busy()" [attr.aria-label]="t().ndRemove + ': ' + f.text" (click)="decide([f.id], 'reject')">{{ t().ndRemove }}</button>
                  </span>
                </li>
              }
            </ul>
          }
          <p class="why"><b>{{ t().ndWhy }}</b> {{ c.reason }}</p>
          @if (c.kind === 'single') {
            @let left = expiry(c.expires);
            <p class="meta" [class.warn]="left.soon">{{ t().ndExpires }} {{ left.text }} · {{ t().ndNever }}</p>
          }
          @if (armed()?.id === c.id) {
            <p class="meta warn" role="status">{{ armed()!.decision === 'approve' ? t().ndArmApprove : t().ndArmReject }}</p>
          }
          <p class="acts">
            @if (c.kind === 'single') {
              <button type="button" class="btn primary" [disabled]="busy()" aria-keyshortcuts="a" (click)="decide([c.id], 'approve')">{{ t().ndApprove }}</button>
              <button type="button" class="btn" [disabled]="busy()" (click)="decide([c.id], 'edit')">{{ t().ndEditMisato }}</button>
              <button type="button" class="btn danger" [disabled]="busy()" aria-keyshortcuts="r" (click)="decide([c.id], 'reject')">{{ t().ndReject }}</button>
            } @else {
              <button type="button" class="btn primary" [disabled]="busy()" aria-keyshortcuts="a" (click)="decide(c.ids, 'approve')">{{ t().ndApproveAll }}</button>
              <button type="button" class="btn danger" [disabled]="busy()" aria-keyshortcuts="r" (click)="decide(c.ids, 'reject')">{{ t().ndRemoveAll }}</button>
            }
          </p>
        </article>
      } @empty {
        <p class="meta">{{ t().ndNone }}</p>
      }
      <p role="status" class="meta" [class.danger]="note()?.bad">{{ note()?.text ?? '' }}</p>
      @if (cards().length) {
        <p class="meta small">{{ t().ndKeys }}</p>
      }
    </nerv-panel>
  `,
  styles: `
    :host {
      display: block;
      font-size: 0.85rem;
    }
    .card {
      border: 1px solid var(--border);
      border-left: 3px solid var(--muted);
      border-radius: 4px;
      padding: 8px;
      margin: 0 0 8px;
      background: var(--panel2);
    }
    .card[data-pattern='blue'] {
      border-left-color: var(--accent);
    }
    .card[data-pattern='orange'] {
      border-left-color: var(--warn);
    }
    .card.armed {
      outline: 2px solid var(--warn);
    }
    .card p {
      margin: 4px 0;
    }
    .row {
      display: flex;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
    }
    .badge {
      color: var(--muted);
      font-size: 0.75rem;
      text-transform: uppercase;
    }
    .meta {
      color: var(--muted);
    }
    .small {
      font-size: 0.8rem;
    }
    .ok {
      color: var(--ok);
    }
    .warn {
      color: var(--warn);
    }
    .danger {
      color: var(--danger);
    }
    .args {
      margin: 4px 0;
      white-space: pre-wrap;
      overflow-wrap: anywhere;
      font-size: 0.75rem;
      color: var(--text);
    }
    .kv {
      display: grid;
      grid-template-columns: max-content 1fr;
      gap: 2px 8px;
      margin: 4px 0;
    }
    .kv dt {
      color: var(--muted);
    }
    .kv dd {
      margin: 0;
      overflow-wrap: anywhere;
    }
    .verdicts {
      display: flex;
      gap: 4px;
      flex-wrap: wrap;
    }
    .chip {
      border: 1px solid var(--border);
      border-radius: 999px;
      padding: 0 6px;
      font-size: 0.75rem;
    }
    .chip[data-vote='approve'] {
      border-color: var(--ok);
    }
    .chip[data-vote='reject'] {
      border-color: var(--danger);
    }
    .facts {
      list-style: none;
      padding: 0;
      margin: 4px 0;
    }
    .facts li {
      display: flex;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
      padding: 2px 0;
    }
    .acts {
      display: flex;
      gap: 6px;
      flex-wrap: wrap;
    }
    .btn {
      background: var(--panel2);
      color: var(--text);
      border: 1px solid var(--border);
      border-radius: 4px;
      padding: 2px 8px;
      cursor: pointer;
    }
    .btn:hover,
    .btn:focus-visible {
      border-color: var(--accent);
    }
    .btn.primary {
      border-color: var(--accent);
    }
    .btn.danger {
      color: var(--danger);
    }
  `,
})
export class NeedsPanel {
  private readonly session = inject(Session);
  private readonly feed = inject(LiveFeed);
  private readonly lang = inject(Language);
  protected readonly t = this.lang.t;
  protected readonly cards = computed(() =>
    needCards(this.feed.approvals(), this.feed.sorties(), this.lang.lang() === 'it' ? 'it' : 'en'),
  );
  protected readonly busy = signal(false);
  protected readonly armed = signal<{ id: string; decision: 'approve' | 'reject' } | null>(null);
  protected readonly note = signal<{ text: string; bad: boolean } | null>(null);

  protected expiry(expires: number) {
    return expiresIn(expires, Date.now());
  }

  /** a or r: the first press arms the focused card (else the first), the second decides it. */
  protected key(e: KeyboardEvent): void {
    const target = e.target as HTMLElement | null;
    if (e.metaKey || e.ctrlKey || e.altKey || target?.closest('input, textarea, select, [contenteditable="true"]')) return;
    const decision = e.key === 'a' ? 'approve' : e.key === 'r' ? 'reject' : null;
    if (!decision) {
      this.armed.set(null);
      return;
    }
    const focused = target?.closest<HTMLElement>('[data-card]')?.dataset['card'];
    const card: NeedCard | undefined = this.cards().find((c) => c.id === focused) ?? this.cards()[0];
    if (!card) return;
    const armed = this.armed();
    if (armed && armed.id === card.id && armed.decision === decision) {
      this.armed.set(null);
      void this.decide(card.kind === 'memory' ? card.ids : [card.id], decision);
    } else this.armed.set({ id: card.id, decision });
  }

  protected async decide(ids: string[], decision: Decision): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.armed.set(null);
    this.note.set(null);
    const body = decision === 'use-fix' ? { decision: 'approve', useSuggestedFix: true } : { decision };
    try {
      const results = (await Promise.all(
        ids.map((id) => this.session.request('approvals/' + id, { method: 'POST', body: JSON.stringify(body) })),
      )) as { decision?: string; error?: string; failure?: { en: { reason: string; next: string }; it?: { reason: string; next: string } } }[];
      const failed = results.find((r) => r.failure || r.error);
      if (failed) {
        const words = failed.failure ? (this.lang.lang() === 'it' && failed.failure.it) || failed.failure.en : null;
        this.note.set({ text: `${this.t().ndFailed} ${words ? words.reason + ' ' + words.next : failed.error}`, bad: true });
      }
    } catch (e) {
      this.note.set({ text: `${this.t().ndDecisionFailed} ${(e as Error).message}`, bad: true });
    } finally {
      this.busy.set(false);
      void this.feed.refresh();
    }
  }
}
