import { Component, computed, DestroyRef, inject, signal } from '@angular/core';
import { BxButton, BxDisclosure } from '@voidbrain/bricks/components';
import { sameValue } from '../../src/dashboard-view.ts';
import { pilotsWords, toolsView } from '../../src/pilots-view.ts';
import { Language } from './language.ts';
import { RequestError, Session } from './session.ts';
import { ThemeService } from './theme.ts';
import { Panel } from './ui.ts';

/** Tools change when the owner grants one: read them once a minute, as the old dashboard did. */
const POLL_MS = 60_000;

/**
 * F-130-T29: the tools on /full, moved from the old dashboard: the MCP tools granted on this base (server, EVA class,
 * effect, version), the suspended ones with why (Grant again when a tool changed since it was granted: POST
 * /api/tools/regrant), and NERV's own tools folded away. Rows and words in src/pilots-view.ts.
 */
@Component({
  selector: 'nerv-tools-panel',
  imports: [Panel, BxButton, BxDisclosure],
  template: `
    <nerv-panel [heading]="w().toolsTitle" headingId="dash-tools" id="tools">
      @if (failure()) {
        <p class="warn" role="status" data-testid="to-failed">{{ failure() }}</p>
      }
      @if (view(); as v) {
        @for (t of v.granted; track t.name) {
          <div class="tool" [attr.data-tool]="t.name">
            <p class="head">
              <strong>{{ t.name }}</strong> <span class="meta">{{ t.line }}</span>
            </p>
            <p class="meta">{{ t.detail }}</p>
          </div>
        }
        @for (s of v.suspended; track s.name) {
          <div class="tool" [attr.data-tool]="s.name">
            <p class="head">
              <strong>{{ s.name }}</strong> <span class="warn">{{ w().suspended }}</span>
            </p>
            <p class="meta">{{ s.why }}</p>
            @if (s.regrant) {
              <bx-button size="sm" data-testid="to-regrant" [disabled]="busy()" (pressed)="regrant()">
                {{ w().regrant }}
              </bx-button>
            }
          </div>
        }
        @if (v.none) {
          <p class="meta" data-testid="to-none">{{ w().noTools }}</p>
        }
        @if (v.own.length) {
          <bx-disclosure [summary]="w().own(v.own.length)" data-testid="to-own">
            <ul class="own">
              @for (t of v.own; track t.name) {
                <li>
                  <strong>{{ t.name }}</strong> <span class="meta">· {{ t.detail }}</span>
                </li>
              }
            </ul>
          </bx-disclosure>
        }
      } @else {
        <p class="meta">{{ w().reading }}</p>
      }
    </nerv-panel>
  `,
  styles: `
    :host {
      display: block;
      min-width: 0;
    }
    /* The Bricks pieces read the Bricks tokens: map them to the workspace's. */
    nerv-panel {
      --bx-text: var(--text);
      --bx-text-muted: var(--muted);
      --bx-border: var(--border);
      --bx-accent: var(--accent);
      --bx-on-accent: var(--brand-fg);
      --bx-surface: var(--panel);
      --bx-surface-raised: var(--panel2);
      --bx-disclosure-fg: var(--accent);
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
    .tool {
      padding: 8px 0;
      border-bottom: 1px solid var(--border);
      overflow-wrap: anywhere;
    }
    .tool p {
      margin: 0;
    }
    .head {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      gap: 8px;
      font-size: 14px;
    }
    .own {
      margin: 0;
      padding-left: 18px;
      font-size: 13px;
      overflow-wrap: anywhere;
    }
  `,
})
export class ToolsPanel {
  private readonly session = inject(Session);
  private readonly language = inject(Language);
  private readonly theme = inject(ThemeService);
  private readonly body = signal<unknown>(null, { equal: sameValue });
  protected readonly busy = signal(false);
  protected readonly failure = signal('');
  protected readonly w = computed(() => pilotsWords(this.language.lang(), this.theme.choice().theme === 'eva'));
  protected readonly view = computed(() => (this.body() ? toolsView(this.body(), this.language.lang()) : null));

  constructor() {
    void this.load();
    const timer = setInterval(() => void this.load(), POLL_MS);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }

  protected async regrant(): Promise<void> {
    this.busy.set(true);
    try {
      await this.session.request('tools/regrant', { method: 'POST', body: '{}' });
      await this.load();
    } catch (e) {
      this.failure.set(e instanceof RequestError ? e.message : String(e));
    } finally {
      this.busy.set(false);
    }
  }

  private async load(): Promise<void> {
    try {
      this.body.set(await this.session.request('tools'));
      this.failure.set('');
    } catch (e) {
      this.failure.set(e instanceof RequestError ? e.message : String(e));
    }
  }
}
