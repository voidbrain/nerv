import { Component, computed, inject, Injectable, input, output, signal } from '@angular/core';
import { BxDraftBar, BxInput, BxSelect } from '@voidbrain/bricks/components';
import { BxDataTable, type TableCellActionEvent, type TableColumn, type TableRow } from '@voidbrain/bricks/patterns';
import { latestFindings, reviewJob, type Finding, type Review, type SummaryRow } from '../../src/workshop-health.ts';
import {
  adoptionEffect,
  markOf,
  type Measure,
  type ReviewMark,
  type ReviewMarksAnswer,
} from '../../src/review-marks.ts';
import {
  draftsOf,
  evidenceKind,
  overLimit,
  SEND_LIMITS,
  sendFindingDecisions,
  toggleDraft,
  type FindingDrafts,
} from '../../src/finding-send.ts';
import { Language } from './language.ts';
import { Session } from './session.ts';
import { WorkshopStatus } from './workshop-status.ts';

/** A pull request's link as "#123"; anything else as it is. */
export const prLabel = (url: string): string => {
  const n = /\/pull\/(\d+)$/.exec(url)?.[1];
  return n ? `#${n}` : url;
};

/**
 * F-203-T08: what the project panels keep while they open and close (provided by the Summary panel, so it outlives a
 * panel): the choices made on findings and not sent yet (src/finding-send.ts); the declines and the accepted findings
 * sent since the view was read; Send's state and the declines it saved, per project; what a Launch said.
 */
@Injectable()
export class SummaryFindings {
  private readonly language = inject(Language);
  private readonly t = this.language.t;
  private readonly session = inject(Session);
  private readonly indexStatus = inject(WorkshopStatus);
  /** F-196-T02: Accept on a proposal and Send for accepted findings open a PR, so they wait while the index is stale. */
  readonly prWaits = computed(() => (this.indexStatus.stale() ? this.t().liStaleWaits : ''));
  private readonly findingDrafts = signal<FindingDrafts>(new Map());
  readonly declinedNow = signal<ReadonlyMap<string, string>>(new Map());
  readonly sentNow = signal<ReadonlySet<string>>(new Set());
  readonly inspecting = signal('');
  readonly sending = signal<ReadonlySet<string>>(new Set());
  readonly sendState = signal<
    ReadonlyMap<string, { state: 'waiting' | 'error' | 'idle'; text: string; saved: number }>
  >(new Map());
  /** F-166-T03: what a Launch said, by "repo:kind": proposed (the card waits for the owner) or why it was refused. */
  readonly launched = signal<ReadonlyMap<string, string>>(new Map());

  undecided(list: readonly Finding[]): number {
    return list.filter((f) => !f.decision && !(f.key && this.declinedNow().has(f.key))).length;
  }
  /** "Declined: reason" for a finding declined before or just now; null otherwise. */
  declinedReason(f: Finding): string | null {
    const now = f.key ? this.declinedNow().get(f.key) : undefined;
    if (f.decision !== 'declined' && now === undefined) return null;
    const reason = f.decision === 'declined' ? f.reason : now;
    return reason ? `${this.t().smDeclined}: ${reason}` : this.t().smDeclined;
  }
  draftOf(key: string) {
    return this.findingDrafts().get(key);
  }
  /** F-166-T36: the draft keeps the run day of the finding, for its measure. */
  choose(repo: string, review: Review, finding: Finding, decision: 'accepted' | 'declined'): void {
    const last = review.runs?.at(-1)?.date;
    this.findingDrafts.update((m) =>
      toggleDraft(m, { repo, review: review.kind, finding, decision, reason: '', ...(last ? { last } : {}) }),
    );
  }
  setMeasure(key: string, measure: Measure): void {
    const d = this.findingDrafts().get(key);
    if (d) this.findingDrafts.update((m) => new Map(m).set(key, { ...d, measure }));
  }
  setSkill(key: string, skill: string): void {
    const d = this.findingDrafts().get(key);
    if (d) this.findingDrafts.update((m) => new Map(m).set(key, { ...d, skill }));
  }
  setReason(key: string, reason: string): void {
    const d = this.findingDrafts().get(key);
    if (d) this.findingDrafts.update((m) => new Map(m).set(key, { ...d, reason }));
  }
  draftCount(repo: string): number {
    return draftsOf(this.findingDrafts(), repo).length;
  }
  overLimit(repo: string): boolean {
    return overLimit(draftsOf(this.findingDrafts(), repo));
  }
  limitText(): string {
    return this.t()
      .smSendLimit.replace('{a}', String(SEND_LIMITS.accepted))
      .replace('{d}', String(SEND_LIMITS.declined));
  }
  sendLabel(repo: string): string {
    const n = this.draftCount(repo);
    return n === 1 ? this.t().smSendDecision : this.t().smSendDecisions.replace('{n}', String(n));
  }
  clearDrafts(repo: string): void {
    this.findingDrafts.update((m) => new Map([...m].filter(([, d]) => d.repo !== repo)));
  }

  /** Send (src/finding-send.ts): what it sent or saved leaves the choices; a failure keeps them and says why. */
  async sendDecisions(repo: string): Promise<void> {
    if (this.prWaits()) return;
    const t = this.t();
    this.sending.update((s) => new Set(s).add(repo));
    const out = await sendFindingDecisions(repo, draftsOf(this.findingDrafts(), repo), (path, init) =>
      this.session.request(path, init),
    );
    const done = new Set([...out.sent, ...out.declined.map((d) => d.key)]);
    this.findingDrafts.update((m) => new Map([...m].filter(([k]) => !done.has(k))));
    this.declinedNow.update((m) => new Map([...m, ...out.declined.map((d) => [d.key, d.reason] as const)]));
    this.sentNow.update((s) => new Set([...s, ...out.sent]));
    const error = out.error === 'limit' ? this.limitText() : out.error;
    this.sendState.update((m) =>
      new Map(m).set(repo, {
        state: error ? 'error' : out.sent.length ? 'waiting' : 'idle',
        text: error ? `${t.liNewRecordFailed} ${error}` : '',
        saved: out.declined.length,
      }),
    );
    this.sending.update((s) => new Set([...s].filter((r) => r !== repo)));
  }

  async launch(repo: string, kind: string): Promise<void> {
    const job = reviewJob(repo, kind);
    if (!job) return;
    const say = (text: string) => this.launched.update((m) => new Map(m).set(`${repo}:${kind}`, text));
    say(this.t().smProposing);
    try {
      await this.session.request('actions', { method: 'POST', body: JSON.stringify(job) });
      say(this.t().smLaunched);
    } catch (e) {
      say(`${this.t().liNewRecordFailed} ${e instanceof Error ? e.message : ''}`);
    }
  }
}

/**
 * F-203-T08: one project's panel under its row in the Summary: its procedures with Launch and Open result, each
 * review's result mark and findings with Accept, Decline and Inspect, and the one Send for the panel. The table's rows,
 * the marks and the dialog a result opens in stay with the Summary panel.
 */
@Component({
  selector: 'nerv-summary-project',
  imports: [BxDataTable, BxDraftBar, BxInput, BxSelect],
  styleUrl: './summary-cards.css',
  template: `
    @if (row(); as r) {
      <article class="project" data-testid="li-summary-project" [attr.data-repo]="r.repo">
        <h3 class="name">{{ r.emoji ? r.emoji + ' ' : '' }}{{ r.label }}</h3>
        @if (r.readError) {
          <p class="warn" data-testid="li-summary-read-error">{{ t().smCannotRead }}: {{ r.readError }}</p>
        }
        @if (rows().length) {
          <!-- Every procedure the project runs, in the columns' order; a click focuses its button (Safari does not),
               so the result dialog returns focus there. -->
          <div class="procedures" (click)="focusButton($event)">
            <bx-data-table
              data-testid="li-summary-procedures"
              [label]="t().smReviews + ' · ' + r.label"
              [columns]="columns()"
              [rows]="rows()"
              (cellAction)="action.emit($event)"
            />
          </div>
          @for (p of rows(); track p.id) {
            @if (store.launched().get(r.repo + ':' + p.id); as said) {
              <p class="meta" role="status" data-testid="li-summary-launched">{{ said }}</p>
            }
          }
          <!-- A review's result marks and findings under the table, each under its review's name. -->
          @for (v of r.reviews; track v.kind) {
            @if (findingsOf(v) || (v.result && v.last) || effectText(r.repo, v)) {
              <section class="review" data-testid="li-summary-review" [attr.data-kind]="v.kind">
                <h4 class="kind">{{ kindName()(v.kind) }}</h4>
                @if (findingsOf(v); as list) {
                  <!-- What is left to decide of this run's findings; ✓ when every one is decided. -->
                  <span class="mark" data-testid="li-summary-mark" [class.flag]="!!store.undecided(list)">{{
                    store.undecided(list) ? t().smFindingsLeft.replace('{n}', '' + store.undecided(list)) : t().smAllDecided
                  }}</span>
                } @else if (v.result && v.last) {
                  <span class="mark" data-testid="li-summary-mark" [class.flag]="!markOf(r.repo, v)">{{
                    markText(r.repo, v)
                  }}</span>
                }
                @if (effectText(r.repo, v); as effect) {
                  <span class="mark" data-testid="li-summary-effect">{{ effect }}</span>
                }
                @if (findingsOf(v); as list) {
                  @if (list.length) {
                    <ul class="findings" [attr.aria-label]="t().smFindings + ' · ' + kindName()(v.kind)">
                      @for (f of list; track f.id) {
                        <li data-testid="li-summary-finding" [attr.data-finding]="f.id">
                          <span class="finding-text">{{ f.text }}</span>
                          @if (f.decision === 'accepted') {
                            <span class="decided">
                              {{ t().smAccepted }}
                              @if (f.pr) {
                                <a [href]="f.pr" target="_blank" rel="noopener">{{ prLabel(f.pr) }}</a>
                              }
                            </span>
                          } @else if (store.declinedReason(f); as said) {
                            <span class="decided">{{ said }}</span>
                          } @else if (f.key && store.sentNow().has(f.key)) {
                            <span class="decided" role="status">{{ t().smSentWaiting }}</span>
                          } @else if (f.key) {
                            <span class="finding-actions" role="group" [attr.aria-label]="f.text">
                              <button
                                type="button"
                                class="open"
                                data-testid="li-summary-finding-accept"
                                [attr.aria-pressed]="store.draftOf(f.key)?.decision === 'accepted'"
                                (click)="store.choose(r.repo, v, f, 'accepted')"
                              >
                                {{ t().smAccept }}
                              </button>
                              <button
                                type="button"
                                class="open"
                                data-testid="li-summary-finding-decline"
                                [attr.aria-pressed]="store.draftOf(f.key)?.decision === 'declined'"
                                (click)="store.choose(r.repo, v, f, 'declined')"
                              >
                                {{ t().smDecline }}
                              </button>
                              <button
                                type="button"
                                class="open"
                                [attr.aria-expanded]="store.inspecting() === f.key"
                                (click)="store.inspecting.set(store.inspecting() === f.key ? '' : f.key)"
                              >
                                {{ t().smInspect }}
                              </button>
                            </span>
                            @if (store.draftOf(f.key)?.decision === 'declined') {
                              <bx-input
                                class="finding-reason"
                                data-testid="li-summary-finding-reason"
                                [ariaLabel]="t().smGapReason"
                                [placeholder]="t().smGapReason"
                                [value]="store.draftOf(f.key)?.reason ?? ''"
                                (valueChange)="store.setReason(f.key, $event)"
                              />
                            }
                            @if (store.draftOf(f.key)?.decision === 'accepted') {
                              <!-- How this finding's adoption is measured at the next run, on the card. -->
                              <bx-select
                                class="finding-reason"
                                data-testid="li-summary-finding-measure"
                                [selectId]="'li-summary-measure-' + f.key"
                                [ariaLabel]="t().smMeasure + ' · ' + f.text"
                                [options]="measureOptions()"
                                [value]="store.draftOf(f.key)?.measure ?? ''"
                                (valueChange)="store.setMeasure(f.key, $any($event))"
                              />
                              @if (store.draftOf(f.key)?.measure === 'skill') {
                                <bx-input
                                  class="finding-reason"
                                  data-testid="li-summary-finding-measure-skill"
                                  [ariaLabel]="t().smMeasureSkillName"
                                  [placeholder]="t().smMeasureSkillName"
                                  [value]="store.draftOf(f.key)?.skill ?? ''"
                                  (valueChange)="store.setSkill(f.key, $event)"
                                />
                              }
                            }
                            @if (store.inspecting() === f.key) {
                              <!-- Inspect only reads the evidence: a link opens outside, a document in the dialog. -->
                              <span class="evidence" data-testid="li-summary-evidence">
                                {{ t().smEvidence }}:
                                @switch (evidenceKind(f.evidence)) {
                                  @case ('url') {
                                    <a [href]="f.evidence" target="_blank" rel="noopener">{{ f.evidence }}</a>
                                  }
                                  @case ('doc') {
                                    <span>{{ f.evidence }}</span>
                                    <button
                                      type="button"
                                      class="open"
                                      (click)="openResult.emit({ file: f.evidence!, event: $event })"
                                    >
                                      {{ t().smOpenEvidence }}
                                    </button>
                                  }
                                  @case ('path') {
                                    <span>{{ f.evidence }}</span>
                                  }
                                  @default {
                                    <span>{{ t().smNoEvidence }}</span>
                                  }
                                }
                              </span>
                            }
                          }
                        </li>
                      }
                    </ul>
                  }
                }
              </section>
            }
          }
          <!-- One Send for the panel: the accepted findings as one PR behind one approval card, then the declines saved. -->
          <bx-draft-bar
            [compact]="true"
            [hasDraft]="store.draftCount(r.repo) > 0"
            [busy]="store.sending().has(r.repo)"
            [state]="store.sendState().get(r.repo)?.state ?? 'idle'"
            [commitLabel]="store.sendLabel(r.repo)"
            [dropLabel]="t().smClearDecisions"
            [savingText]="t().liNewRecordSending"
            [waitingText]="t().liNewRecordWaiting"
            [errorText]="store.sendState().get(r.repo)?.text ?? ''"
            [commitDisabled]="store.overLimit(r.repo) || !!store.prWaits()"
            [draftText]="store.prWaits()"
            commitTestId="li-summary-send-decisions"
            (commit)="store.sendDecisions(r.repo)"
            (dropDraft)="store.clearDrafts(r.repo)"
          />
          @if (store.overLimit(r.repo)) {
            <p class="meta" data-testid="li-summary-send-limit">{{ store.limitText() }}</p>
          }
          @if (store.sendState().get(r.repo)?.saved; as saved) {
            <p class="meta" role="status" data-testid="li-summary-declines-saved">
              {{ t().smDeclinesSaved.replace('{n}', '' + saved) }}
            </p>
          }
        } @else {
          <p class="meta">{{ t().smNoReviews }}</p>
        }
      </article>
    }
  `,
  styles: `
    :host {
      display: block;
      min-width: 0;
    }
    bx-data-table {
      position: relative;
      font-size: 0.85rem;
    }
    .meta {
      font-size: 0.8rem;
      color: var(--muted);
    }
    .warn {
      color: var(--warn);
      font-weight: 600;
    }
    .kind {
      color: var(--text);
      min-width: 7em;
    }
    /* The panel's table of procedures scrolls on its own at phone width. */
    .procedures {
      min-width: 0;
    }
    /* A review's result marks and findings under the table, its name as a small heading. */
    .review {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: var(--bx-space-1) var(--bx-space-2);
      font-size: 0.85rem;
      color: var(--muted);
    }
    .review .kind {
      flex-basis: 100%;
      margin: 0;
      font-size: 0.85rem;
    }
    /* A run's findings under its review, each with its decision or its buttons. */
    .findings {
      flex-basis: 100%;
      list-style: none;
      margin: 2px 0 4px;
      padding: 0 0 0 12px;
      display: grid;
      gap: 4px;
      min-width: 0;
    }
    .findings li {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 2px 8px;
      min-width: 0;
    }
    .finding-text {
      color: var(--text);
      overflow-wrap: anywhere;
      min-width: 0;
    }
    .finding-actions {
      display: inline-flex;
      flex-wrap: wrap;
      gap: var(--bx-space-1);
    }
    .finding-actions .open[aria-pressed='true'] {
      color: var(--brand-fg);
      background: var(--accent);
      border-color: var(--accent);
    }
    .decided,
    .evidence {
      overflow-wrap: anywhere;
      min-width: 0;
    }
    .evidence {
      flex-basis: 100%;
    }
    .finding-reason {
      flex: 1 1 12em;
      min-width: 0;
    }
  `,
})
export class SummaryProject {
  readonly row = input.required<SummaryRow>();
  /** The procedures' table: its columns and this project's rows. */
  readonly columns = input.required<TableColumn[]>();
  readonly rows = input.required<TableRow[]>();
  readonly marks = input.required<readonly ReviewMark[]>();
  readonly measured = input.required<Omit<ReviewMarksAnswer, 'marks'>>();
  readonly kindName = input.required<(kind: string) => string>();
  /** A procedure's Launch, Open result or Open guide; the Summary panel does it. */
  readonly action = output<TableCellActionEvent>();
  /** A finding's evidence document to read in the Summary's dialog. */
  readonly openResult = output<{ file: string; event: Event }>();
  protected readonly t = inject(Language).t;
  protected readonly store = inject(SummaryFindings);
  protected readonly evidenceKind = evidenceKind;
  protected readonly prLabel = prLabel;
  /** F-166-T12, F-166-T36: how an accepted finding is measured at the next run. */
  protected readonly measureOptions = computed(() => {
    const t = this.t();
    return [
      { value: '', label: t.smMeasureNone },
      { value: 'findings', label: t.smMeasureFindings },
      { value: 'skill', label: t.smMeasureSkill },
      { value: 'tokens', label: t.smMeasureTokens },
    ];
  });

  protected findingsOf(review: Review): Finding[] | null {
    return latestFindings(review);
  }
  protected focusButton(event: Event): void {
    (event.target as HTMLElement | null)?.closest('button')?.focus({ preventScroll: true });
  }
  protected markOf(repo: string, review: { last: string | null; result?: string }): ReviewMark | null {
    return markOf(this.marks(), repo, review);
  }

  /** To check, or Evaluated with the owner's note; F-166-T36: a mark from before, Accepted or Declined, too. */
  protected markText(repo: string, review: { last: string | null; result?: string }): string {
    const m = this.markOf(repo, review);
    if (!m) return this.t().smToCheck;
    return m.note ? `${this.t().smEvaluated}: ${m.note}` : this.t().smEvaluated;
  }

  /**
   * F-166-T12: the effect of the newest measure among this review's runs, compared with the run after it: "Adoption
   * worked: 4 → 1 findings still open"; null when none names a measure. F-166-T36: an accepted finding's measure, or
   * a result's from before.
   */
  protected effectText(repo: string, review: Review): string | null {
    const runs = review.runs;
    if (!runs) return null;
    const t = this.t();
    const m = [
      ...this.marks().filter(
        (x) => x.repo === repo && x.measure && runs.some((r) => r.date === x.last && r.result === x.file),
      ),
      ...(this.measured().measures ?? []).filter(
        (x) => x.repo === repo && x.review === review.kind && runs.some((r) => r.date === x.last),
      ),
    ].sort((a, b) => b.last.localeCompare(a.last))[0];
    const e = m ? adoptionEffect(runs, m, this.measured().tokens) : null;
    if (!m || !e) return null;
    const what =
      m.measure === 'findings'
        ? t.smMeasureFindings
        : m.measure === 'tokens'
          ? t.smMeasureTokens
          : `${t.smMeasureSkill} ${m.skill}`;
    if (e.state === 'waiting') return `${t.smEffect} (${what}): ${t.smEffectWaiting}`;
    if (e.state === 'not measured') return `${t.smEffect} (${what}): ${t.smEffectNotMeasured}`;
    const word = e.state === 'worked' ? t.smEffectWorked : e.state === 'worse' ? t.smEffectWorse : t.smEffectSame;
    return `${t.smEffect} (${what}): ${word}, ${e.before} → ${e.after}`;
  }
}
