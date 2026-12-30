import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { BxBadge, BxSelect, BxTopologyMap, type SelectOption } from '@voidbrain/bricks/components';
import { sameValue } from '../../src/dashboard-view.ts';
import { modelRouteView, type ModelRouteWords } from '../../src/model-route-map.ts';
import { Language } from './language.ts';
import { LiveFeed } from './live-feed.ts';
import { RequestError, Session } from './session.ts';
import { ThemeService } from './theme.ts';

/**
 * F-158-T03: live model-routing graph in the Models panel, drawn with Bricks' bx-topology-map from
 * GET /api/models/routing. Columns run left to right (request, pilot, role, route, model); the newest decision's
 * path is lit by default, past decisions (including ones whose model is no longer in settings) can be chosen, and
 * the active path is listed with routeReason's sentence per hop in the page's voice and language.
 */
@Component({
  selector: 'nerv-model-route',
  imports: [BxBadge, BxSelect, BxTopologyMap],
  template: `
    <section class="mr-section" [attr.aria-label]="heading()" data-testid="model-route">
      <div class="mr-head">
        <h3 class="mr-title">{{ heading() }}</h3>
        @if (view(); as v) {
          @if (v.choices.length) {
            <div class="mr-picker">
              <label class="mr-label" for="mdl-route-decision">{{ t().mrDecision }}</label>
              <bx-select
                selectId="mdl-route-decision"
                data-testid="mr-decision"
                [options]="decisionOptions()"
                [value]="v.activeId"
                (valueChange)="pickDecision($event)"
              />
            </div>
          }
        }
      </div>
      @if (!loaded()) {
        <p class="mr-note">{{ t().mrLoading }}</p>
      } @else if (unread(); as err) {
        <p class="mr-warn" role="alert">{{ t().mrUnread }} {{ err }}</p>
      } @else if (view(); as v) {
        <div class="mr-scroll" data-testid="mr-scroll">
          <div class="mr-canvas">
            <div class="mr-cols" aria-hidden="true">
              @for (col of v.columns; track col.id) {
                <span>{{ col.label }}</span>
              }
            </div>
            <bx-topology-map
              [style.--bx-topology-map-height]="v.height + 'px'"
              [label]="v.label"
              [labels]="v.labels"
              [nodes]="v.nodes"
              [links]="v.links"
              [packets]="packets()"
              [(selected)]="pickedNode"
            />
          </div>
        </div>
        @if (v.path.length) {
          <h4 class="mr-path-head" data-testid="mr-path-head">
            <span>{{ eva() ? t().mrPathHeadingEva : t().mrPathHeading }}</span>
            @if (v.activeAt) {
              <time class="mr-time" [attr.datetime]="v.activeAtIso" [attr.title]="v.activeAtFull">
                <span aria-hidden="true">{{ v.activeAt }}</span>
                <span class="sr-only">{{ v.activeAtFull }}</span>
              </time>
            }
            @if (v.removedModel) {
              <bx-badge tone="warn">{{ t().mrRemoved }}</bx-badge>
            }
          </h4>
          @if (v.removedModel) {
            <p class="mr-warn" data-testid="mr-removed-note">{{ t().mrRemovedNote }}</p>
          }
          <ol
            class="mr-path"
            [attr.aria-label]="eva() ? t().mrPathHeadingEva : t().mrPathHeading"
            data-testid="mr-path"
          >
            @for (step of v.path; track step.column) {
              <li [attr.data-column]="step.column">
                <span class="mr-hop-col">{{ step.columnLabel }}:</span>&ngsp;
                <strong>{{ step.label }}</strong>
                @if (step.reason) {
                  <span class="mr-hop-col"> — {{ step.reason }}</span>
                }
              </li>
            }
          </ol>
        } @else {
          <p class="mr-note" data-testid="mr-no-decisions">{{ t().mrNoDecisions }}</p>
        }
      } @else {
        <p class="mr-note" data-testid="mr-empty">{{ t().mrEmpty }}</p>
      }
    </section>
  `,
  styles: `
    :host {
      display: block;
      min-width: 0;
    }
    .mr-section {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: var(--bx-space-3);
      margin-top: var(--bx-space-4);
      min-width: 0;
      font-size: var(--bx-font-size-sm);
      overflow-wrap: anywhere;
    }
    .mr-head {
      display: flex;
      flex-wrap: wrap;
      align-items: end;
      justify-content: space-between;
      gap: var(--bx-space-2) var(--bx-space-3);
    }
    .mr-title {
      margin: 0;
      font-size: var(--bx-font-size-sm);
      font-weight: var(--bx-font-weight-bold);
      letter-spacing: 0.06em;
      text-transform: uppercase;
      color: var(--muted);
    }
    .mr-picker {
      display: grid;
      gap: var(--bx-space-1);
      min-width: 0;
      max-width: 100%;
    }
    .mr-label {
      font-weight: var(--bx-font-weight-medium);
      color: var(--text);
    }
    .mr-note {
      margin: 0;
      color: var(--muted);
    }
    .mr-warn {
      margin: 0;
      color: var(--warn);
    }
    .mr-scroll {
      position: relative;
      overflow-x: auto;
      max-width: 100%;
      min-width: 0;
    }
    .mr-canvas {
      min-width: 820px;
    }
    .mr-cols {
      display: grid;
      grid-template-columns: repeat(5, minmax(0, 1fr));
      padding-inline: var(--bx-space-4);
      margin-bottom: var(--bx-space-1);
      text-align: center;
      font-size: var(--bx-font-size-xs);
      color: var(--muted);
    }
    .mr-path-head {
      display: flex;
      flex-wrap: wrap;
      align-items: baseline;
      gap: var(--bx-space-2);
      margin: 0;
      color: var(--text);
    }
    .mr-time {
      color: var(--muted);
      font-weight: var(--bx-font-weight-regular);
    }
    .mr-path {
      display: grid;
      gap: var(--bx-space-1);
      margin: 0;
      padding-inline-start: var(--bx-space-5);
      color: var(--text);
    }
    .mr-hop-col {
      color: var(--muted);
    }
  `,
})
export class ModelRoute {
  /** Incremented by ModelsPanel after saving a model or pilot setting, so configured columns refresh. */
  readonly refresh = input(0);

  private readonly session = inject(Session);
  private readonly feed = inject(LiveFeed);
  private readonly language = inject(Language);
  private readonly theme = inject(ThemeService);
  protected readonly t = this.language.t;
  protected readonly eva = computed(() => this.theme.choice().theme === 'eva');
  protected readonly heading = computed(() => (this.eva() ? this.t().mrHeadingEva : this.t().mrHeading));

  private readonly body = signal<unknown>(null, { equal: sameValue });
  protected readonly loaded = signal(false);
  protected readonly unread = signal('');
  /** Pinned older decision id; null follows the newest decision as new sorties arrive. */
  private readonly pinnedDecision = signal<string | null>(null);
  protected readonly pickedNode = signal<string | null>(null);

  private readonly words = computed<ModelRouteWords>(() => {
    const t = this.t();
    const eva = this.eva();
    return {
      columns: {
        request: t.mrColRequest,
        pilot: t.mrColPilot,
        role: t.mrColRole,
        route: t.mrColRoute,
        model: t.mrColModel,
      },
      requests: {
        'misato.step': t.mrAskMisato,
        'consultant.advise': t.mrAskAdvice,
        'orchestration.turn': t.mrAskTurn,
        'casper.verdict': t.mrAskVerdict,
      },
      roles: {
        misato: t.mrRoleMisato,
        consultant: t.mrRoleConsultant,
        casper: t.mrRoleCasper,
      },
      routes: eva
        ? { local: t.mrRouteLocalEva, cloud: t.mrRouteCloudEva, subscription: t.mrRouteSubscriptionEva }
        : { local: t.mrRouteLocal, cloud: t.mrRouteCloud, subscription: t.mrRouteSubscription },
      chosen: eva ? t.mrChosenEva : t.mrChosen,
      possible: t.mrPossible,
      removed: t.mrRemoved,
      linkTo: t.mrLinkTo,
      links: t.mrLinks,
      mapLabel: eva ? t.mrMapLabelEva : t.mrMapLabel,
    };
  });

  protected readonly view = computed(
    () =>
      modelRouteView(this.body(), {
        selectedDecisionId: this.pinnedDecision(),
        lang: this.language.lang(),
        voice: this.eva() ? 'eva' : 'plain',
        words: this.words(),
      }),
    { equal: sameValue },
  );

  protected readonly packets = computed(() => this.view()?.packets ?? [], { equal: sameValue });

  protected readonly decisionOptions = computed<SelectOption[]>(() =>
    (this.view()?.choices ?? []).map((c) => ({ value: c.id, label: c.label })),
  );

  constructor() {
    effect(() => {
      this.refresh();
      this.feed.sorties();
      untracked(() => void this.load());
    });
  }

  protected pickDecision(id: string): void {
    const newest = this.view()?.choices[0]?.id;
    this.pinnedDecision.set(!id || id === newest ? null : id);
  }

  private async load(): Promise<void> {
    try {
      const data = await this.session.request('models/routing');
      this.body.set(data);
      this.unread.set('');
    } catch (e) {
      this.unread.set(e instanceof RequestError ? e.message : String(e));
    } finally {
      this.loaded.set(true);
    }
  }
}
