import { Component, computed, DestroyRef, inject, signal } from '@angular/core';
import { BxBadge, BxHeartbeatTrace } from '@voidbrain/bricks/components';
import { sameValue } from '../../src/dashboard-view.ts';
import { cagesView, cagesWords, unitMark, type Cage, type EvaInstancesSnapshot } from '../../src/eva-cages-view.ts';
import { Language } from './language.ts';
import { RequestError, Session } from './session.ts';
import { ThemeService } from './theme.ts';
import { Panel } from './ui.ts';

const POLL_MS = 10_000;

/**
 * F-130-T31: the EVA cages on /full, moved from the old dashboard: the four classes of GET /api/eva/instances with
 * their heartbeat (faster while a job runs, flat with no machine online), the jobs in each, and the machines with their
 * slots. B-144: a poll that brings the same answer changes nothing in the page, so no picture reloads and no heartbeat
 * restarts. Under Eva each cage shows its unit's picture where the owner has one, else the unit's drawn mark. No Bricks
 * part draws that mark: it is the old page's own (unitMark).
 */
@Component({
  selector: 'nerv-eva-cages-panel',
  imports: [BxBadge, BxHeartbeatTrace, Panel],
  template: `
    <nerv-panel [heading]="w().title" headingId="dash-cages" id="cages">
      <span panel-meta class="meta" data-testid="ec-sub">{{ read() ? view().summary : '' }}</span>
      @if (failure()) {
        <p class="warn" role="status" data-testid="ec-failed">{{ failure() }}</p>
      }
      @if (read()) {
        <div class="cages">
          @for (c of view().cages; track c.id) {
            <section class="cage" [attr.data-eva]="c.id" [attr.aria-label]="c.name + ' · ' + c.label">
              <p class="head">
                @if (eva()) {
                  @let mark = marks[c.id];
                  <span class="unit" aria-hidden="true" [style.color]="colour(c.id)">
                    <svg viewBox="0 0 24 16" shape-rendering="crispEdges">
                      <path class="pattern" [attr.d]="mark.pattern" />
                      <path [attr.d]="mark.digit" />
                    </svg>
                    <img alt="" [src]="'dashboard/assets/eva/' + c.id + '.png'" [class.there]="pictures().has(c.id)" (load)="arrived(c.id)" />
                  </span>
                }
                <strong [style.color]="colour(c.id)">{{ c.name }}</strong>
                <span class="meta">{{ c.label }}</span>
              </p>
              <bx-heartbeat-trace
                [label]="w().heartbeat(c.name)"
                [state]="c.beats ? 'alive' : 'stopped'"
                [rate]="c.rate"
                [stateLabels]="{ alive: c.state, late: c.state, stopped: c.state }"
              />
              @for (j of c.jobs; track j.id) {
                <p class="job">
                  <span><strong>{{ j.pilot }}</strong>&ngsp;<span class="meta">{{ j.line }}</span></span>
                  <bx-badge [tone]="j.tone">{{ j.state }}</bx-badge>
                </p>
              } @empty {
                <p class="meta">{{ w().empty }}</p>
              }
            </section>
          }
        </div>
        <ul class="machines">
          @for (m of view().machines; track m.id) {
            <li [attr.data-machine]="m.id">
              <strong [class.ok]="m.online">{{ m.name }}</strong>&ngsp;<span class="meta">{{ m.line }}</span>
              @if (m.note) {
                <span class="meta">· {{ m.note }}</span>
              }
            </li>
          } @empty {
            <li class="meta">{{ w().none }}</li>
          }
        </ul>
      } @else if (!failure()) {
        <p class="meta">{{ w().reading }}</p>
      }
    </nerv-panel>
  `,
  styles: `
    :host {
      display: block;
      min-width: 0;
      container-type: inline-size;
    }
    /* The Bricks pieces read the Bricks tokens: map them to the workspace's. */
    nerv-panel {
      --bx-text: var(--text);
      --bx-text-muted: var(--muted);
      --bx-border: var(--border);
      --bx-accent: var(--accent);
      --bx-on-status: var(--brand-fg);
      --bx-ok: var(--ok);
      --bx-warn: var(--warn);
      --bx-danger: var(--danger);
      --bx-surface: var(--panel);
      --bx-surface-raised: var(--panel2);
      --bx-surface-sunken: var(--bg);
    }
    p {
      margin: 0;
      color: inherit;
      font-size: 14px;
    }
    .meta {
      font-size: 13px;
      color: var(--muted);
    }
    .warn {
      font-size: 13px;
      color: var(--warn);
    }
    .ok {
      color: var(--ok);
    }
    .cages {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 8px;
    }
    @container (max-width: 720px) {
      .cages {
        grid-template-columns: repeat(2, minmax(0, 1fr));
      }
    }
    @container (max-width: 380px) {
      .cages {
        grid-template-columns: minmax(0, 1fr);
      }
    }
    .cage {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      align-content: start;
      gap: 6px;
      padding: 8px;
      border: 1px solid var(--border);
      border-radius: 4px;
      background: var(--panel2);
      overflow-wrap: anywhere;
    }
    .unit {
      position: relative;
      flex: none;
      width: 48px;
      height: 32px;
      background: var(--bg);
      border: 1px solid currentColor;
    }
    .unit svg,
    .unit img {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
      fill: currentColor;
      image-rendering: pixelated;
    }
    .unit .pattern {
      opacity: 0.28;
    }
    .unit img:not(.there) {
      visibility: hidden;
    }
    /* The state under the line: the moving sweep passes beside the line, never over words. */
    bx-heartbeat-trace {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
    }
    .head,
    .job {
      display: flex;
      flex-wrap: wrap;
      gap: 4px 8px;
      align-items: center;
    }
    .job {
      justify-content: space-between;
    }
    .machines {
      list-style: none;
      margin: 8px 0 0;
      padding: 0;
      display: flex;
      flex-wrap: wrap;
      gap: 4px 16px;
      font-size: 14px;
    }
  `,
})
export class EvaCagesPanel {
  private readonly session = inject(Session);
  private readonly language = inject(Language);
  private readonly theme = inject(ThemeService);
  private readonly body = signal<EvaInstancesSnapshot | null>(null, { equal: sameValue });
  protected readonly read = signal(false);
  protected readonly failure = signal('');
  protected readonly marks = {
    'eva-00': unitMark('eva-00'),
    'eva-01': unitMark('eva-01'),
    'eva-02': unitMark('eva-02'),
    'eva-03': unitMark('eva-03'),
  };
  /** The units whose picture loaded: the owner may add them, the build has none. */
  protected readonly pictures = signal<ReadonlySet<string>>(new Set());
  protected readonly eva = computed(() => this.theme.choice().theme === 'eva');
  protected readonly w = computed(() => cagesWords(this.language.lang(), this.eva()));
  protected readonly view = computed(() => cagesView(this.body(), this.language.lang()));

  constructor() {
    void this.load();
    const poll = setInterval(() => void this.load(), POLL_MS);
    inject(DestroyRef).onDestroy(() => clearInterval(poll));
  }

  protected colour(id: Cage['id']): string {
    return `var(--${id.replace('-', '')})`;
  }
  protected arrived(id: Cage['id']): void {
    this.pictures.update((ids) => new Set([...ids, id]));
  }

  private async load(): Promise<void> {
    try {
      this.body.set((await this.session.request('eva/instances')) as EvaInstancesSnapshot);
      this.read.set(true);
      this.failure.set('');
    } catch (e) {
      this.failure.set(e instanceof RequestError ? e.message : String(e));
    }
  }
}
