import { Component, computed, DestroyRef, inject, signal } from '@angular/core';
import { BxTabPanel, BxTabs, type TabItem } from '@voidbrain/bricks/components';
import { sameValue } from '../../src/dashboard-view.ts';
import { SKILL_STAGES, skillsView, skillsWords, type SkillsStage } from '../../src/skills-view.ts';
import { Language } from './language.ts';
import { RequestError, Session } from './session.ts';
import { ThemeService } from './theme.ts';
import { Panel } from './ui.ts';

/** The skills change rarely: read them once a minute, as the old dashboard did. */
const POLL_MS = 60_000;

/**
 * F-130-T10: Kaji's watermelons on /full, moved from the old dashboard: GET /api/skills under the Seed, Sprout, Ripe
 * and Dropped tabs (Create, Try, Use, Dropped in the plain theme), each with its count, every version with its status
 * and evaluation numbers, and the empty state the owner kept. The rows come from src/skills-view.ts.
 */
@Component({
  selector: 'nerv-skills-panel',
  imports: [Panel, BxTabs, BxTabPanel],
  template: `
    <nerv-panel [heading]="words().title" headingId="dash-skills" id="skills">
      <span panel-meta class="meta">{{ words().stages }}</span>
      @switch (view().state) {
        @case ('reading') {
          <p class="meta" role="status">{{ words().reading }}</p>
        }
        @case ('failed') {
          <p class="warn" role="status" data-testid="sk-failed">{{ failure() }}</p>
        }
        @default {
          @if (empty()) {
            <p class="meta" data-testid="sk-empty">{{ words().none }}</p>
          }
          <bx-tabs [label]="words().title" [tabs]="tabs()" [(selected)]="stage" data-testid="sk-tabs">
            @for (s of stages; track s) {
              <ng-template [bxTabPanel]="s">
                @for (r of rows()[s]; track r.key) {
                  <div class="skill" [attr.data-key]="r.key">
                    <p class="head">
                      <strong>{{ r.name }}</strong> <span class="meta">{{ r.status }}</span>
                    </p>
                    <p class="meta">{{ r.title }}</p>
                    <p class="eval">{{ r.evaluation }}</p>
                  </div>
                } @empty {
                  <p class="meta">{{ words().noneHere }}</p>
                }
              </ng-template>
            }
          </bx-tabs>
        }
      }
    </nerv-panel>
  `,
  styles: `
    :host {
      display: block;
      min-width: 0;
    }
    nerv-panel {
      --bx-text: var(--text);
      --bx-text-muted: var(--muted);
      --bx-border: var(--border);
      --bx-accent: var(--accent);
      --bx-on-accent: var(--brand-fg);
      --bx-surface: var(--panel);
      --bx-surface-raised: var(--panel2);
    }
    .meta {
      margin: 0;
      font-size: 13px;
      color: var(--muted);
    }
    .warn {
      margin: 0;
      font-size: 13px;
      color: var(--warn);
    }
    .skill {
      padding: 8px 0;
      border-bottom: 1px solid var(--border);
      overflow-wrap: anywhere;
    }
    .skill p {
      margin: 0;
    }
    .head {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      gap: 8px;
      font-size: 14px;
    }
    .eval {
      font-size: 13px;
    }
  `,
})
export class SkillsPanel {
  private readonly session = inject(Session);
  private readonly language = inject(Language);
  private readonly theme = inject(ThemeService);
  protected readonly stages = SKILL_STAGES;
  protected readonly stage = signal<string>('seed');
  private readonly body = signal<unknown>(null, { equal: sameValue });
  protected readonly failure = signal('');
  protected readonly words = computed(() => skillsWords(this.language.lang(), this.theme.choice().theme === 'eva'));
  protected readonly view = computed(() => skillsView(this.body(), this.language.lang(), this.failure()));
  protected readonly rows = computed(() => {
    const v = this.view();
    return v.state === 'ready' ? v.rows : { seed: [], sprout: [], ripe: [], dropped: [] };
  });
  protected readonly empty = computed(() => {
    const v = this.view();
    return v.state === 'ready' && v.empty;
  });
  protected readonly tabs = computed<TabItem[]>(() => {
    const v = this.view();
    const w = this.words();
    return SKILL_STAGES.map((s: SkillsStage) => ({ id: s, label: `${w[s]} ${v.state === 'ready' ? v.counts[s] : 0}` }));
  });

  constructor() {
    void this.read();
    const timer = setInterval(() => void this.read(), POLL_MS);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }

  private async read(): Promise<void> {
    try {
      this.body.set(await this.session.request('skills'));
      this.failure.set('');
    } catch (e) {
      this.failure.set(e instanceof RequestError ? e.message : String(e));
    }
  }
}
