import { Component, computed, inject, input } from '@angular/core';
import { BxBadge, BxMeter } from '@voidbrain/bricks/components';
import type { AgentSays } from '../../src/terminal-view.ts';
import { Language } from './language.ts';
import { spanText, type AgentUse } from './terminal-use.ts';

/** F-174-T05: the last line of an agent in a terminal's window, and its provider's use as the header read it. */
@Component({
  selector: 'nerv-agent-says',
  imports: [BxMeter],
  template: `
    @if (line() || use()) {
      <div class="says">
        <span class="last" data-testid="tm-line" [title]="line()">{{ line() }}</span>
        @if (use(); as u) {
          <bx-meter
            data-testid="tm-usage"
            [title]="u.title"
            [label]="u.label"
            [value]="u.used"
            [valueText]="u.text"
            [tone]="u.tone"
          />
          <!-- The meter says it to a screen reader. -->
          <span class="use" [class.full]="u.used === 100" aria-hidden="true">{{ u.text }}</span>
        }
      </div>
    }
  `,
  styles: `
    .says {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 12px;
      padding: 4px 8px;
      font-size: 12px;
      color: var(--muted);
      border-bottom: 1px solid var(--border);
    }
    .last {
      flex: 1 1 128px;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .use {
      white-space: nowrap;
    }
    .full {
      color: var(--danger);
    }
    bx-meter {
      flex: 0 1 96px;
    }
  `,
})
export class AgentSaysLine {
  readonly line = input.required<string>();
  readonly use = input<AgentUse>();
}

/** F-174-T05: whether an agent works, waits for the owner or is quiet, on its window's title bar. */
@Component({
  selector: 'nerv-agent-state',
  imports: [BxBadge],
  template: `
    @if (says().state === 'quiet') {
      <bx-badge appearance="outline" tone="neutral" data-testid="tm-badge">{{ quiet() }}</bx-badge>
    } @else {
      <bx-badge [tone]="says().state === 'waiting' ? 'ok' : 'info'" data-testid="tm-badge">{{
        says().state === 'waiting' ? t().tmStateWaiting : t().tmStateWorking
      }}</bx-badge>
    }
  `,
})
export class AgentState {
  protected readonly t = inject(Language).t;
  readonly says = input.required<AgentSays>();
  readonly now = input.required<number>();
  /** "quiet" in its first minute, then with the time. */
  protected readonly quiet = computed(() => {
    const minutes = Math.floor((this.now() - (this.says().since ?? this.now())) / 60_000);
    if (minutes < 1) return this.t().tmStateQuiet;
    return this.t().tmStateQuietFor.replace('{time}', spanText(minutes));
  });
}
