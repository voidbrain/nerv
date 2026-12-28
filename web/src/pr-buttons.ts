import { Component, computed, effect, inject, input, signal } from '@angular/core';
import { BxButton } from '@voidbrain/bricks/components';
import type { LandingTrainView, LandingZoneView } from '../../src/landing-zone.ts';
import { conflictPrompt, prButtons, prWord, type PrButton } from '../../src/pr-buttons.ts';
import type { PrState, PrStateView } from '../../src/pr-state.ts';
import { Language } from './language.ts';
import { Session } from './session.ts';

const TOOL: Record<Exclude<PrButton, 'agent'>, string> = {
  land: 'github.land_pr',
  train: 'github.train_add',
  update: 'github.update_branch',
  rerun: 'github.rerun_failed',
};

/**
 * F-191-T08 (docs/design/F-191-T02.md, build part 4): an open PR's buttons, in the task panel and the coding job view:
 * Land, Add to train, Update from main and Rerun failed check, each the owner's card bound to the PR's head; a
 * conflicting PR offers Send to an agent instead of Land and Update (a coding job, the owner's card). The result is
 * said in words in a polite live region. The PR's state comes from `GET /api/github/pr`, its train from the Landing zone.
 */
@Component({
  selector: 'nerv-pr-buttons',
  imports: [BxButton],
  template: `
    <div class="prb" data-testid="pr-buttons" [attr.data-pr]="pr()" role="group" [attr.aria-label]="'#' + pr()">
      @for (b of buttons(); track b) {
        <bx-button
          size="sm"
          variant="secondary"
          [attr.data-testid]="'pr-' + b"
          [disabled]="busy()"
          (click)="press(b)"
          >{{ label(b) }}</bx-button
        >
      }
      <p class="prb-said" data-testid="pr-said" role="status" aria-live="polite">{{ said() }}</p>
    </div>
  `,
  styles: `
    .prb {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px;
      margin-block: 4px;
    }
    .prb-said {
      margin: 0;
      color: var(--muted);
      font-size: 12px;
    }
  `,
})
export class PrButtons {
  private readonly session = inject(Session);
  protected readonly t = inject(Language).t;
  readonly repo = input.required<string>();
  readonly pr = input.required<number>();
  /** The step or job the PR belongs to, named in the card's request. */
  readonly about = input('');

  private readonly view = signal<PrStateView | null>(null);
  private readonly trains = signal<readonly LandingTrainView[]>([]);
  private readonly acted = signal<{ outcome: string; reason?: string } | null>(null);
  protected readonly busy = signal(false);

  private readonly state = computed((): PrState | null => {
    const v = this.view();
    return v?.state === 'ready' ? v.pr : null;
  });
  protected readonly buttons = computed(() => {
    const pr = this.state();
    return pr ? prButtons(pr) : [];
  });
  protected readonly said = computed(() => {
    const t = this.t();
    const v = this.view();
    if (v?.state === 'failed') return t.prUnavailable;
    const w = prWord(this.state(), this.trains(), this.acted());
    if (!w) return '';
    switch (w.kind) {
      case 'approval':
        return t.prWaiting;
      case 'stopped':
        return t.prStopped.replace('{reason}', w.checks ? t.prChecksFailed.replace('{names}', w.reason) : w.reason);
      case 'train':
        return t.prInTrain.replace('{prs}', w.with.map((n) => '#' + n).join(', '));
      case 'landing':
        return t.prLanding;
      case 'landed':
        return t.prLanded;
      case 'conflict':
        return t.prConflict;
    }
  });

  constructor() {
    effect(() => void this.read(this.repo(), this.pr()));
  }

  protected label(b: PrButton): string {
    const t = this.t();
    return { land: t.prLand, train: t.prTrain, update: t.prUpdate, rerun: t.prRerun, agent: t.prAgent }[b];
  }

  private async read(repo: string, pr: number): Promise<void> {
    try {
      this.view.set(
        (await this.session.request(
          `github/pr?repo=${encodeURIComponent(repo)}&pr=${encodeURIComponent(String(pr))}`,
        )) as PrStateView,
      );
    } catch (e) {
      this.view.set({ state: 'failed', reason: e instanceof Error ? e.message : 'Request failed' });
      return;
    }
    try {
      const zone = (await this.session.request('landing-zone')) as LandingZoneView;
      this.trains.set(zone.state === 'ready' ? zone.trains : []);
    } catch {
      this.trains.set([]); // no Landing zone: the PR's own state still speaks
    }
  }

  protected async press(b: PrButton): Promise<void> {
    const pr = this.state();
    if (!pr || this.busy()) return;
    const ref = `${pr.repo}#${pr.pr}`;
    const action =
      b === 'agent'
        ? {
            tool: 'coding.start_job',
            args: { repoId: pr.repo, agent: 'claude', prompt: conflictPrompt(pr), pr: pr.pr },
          }
        : { tool: TOOL[b], args: { repo: pr.repo, pr: pr.pr, head: pr.head } };
    this.busy.set(true);
    try {
      const r = (await this.session.request('actions', {
        method: 'POST',
        body: JSON.stringify({
          request: `${action.tool} ${ref}${this.about() ? ' (' + this.about() + ')' : ''}`,
          ...action,
          stage: 'production',
        }),
      })) as { outcome: string; reason?: string };
      this.acted.set(r);
    } catch (e) {
      this.acted.set({ outcome: 'refused', reason: e instanceof Error ? e.message : 'Request failed' });
    } finally {
      this.busy.set(false);
    }
  }
}
