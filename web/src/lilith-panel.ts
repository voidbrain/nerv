import { Component, computed, DestroyRef, inject, input, signal } from '@angular/core';
import { BxButton, BxDisclosure, BxInput, BxToggle } from '@voidbrain/bricks/components';
import { sameValue } from '../../src/dashboard-view.ts';
import { factText, lilithEpisodes, lilithFacts, lilithHistory, lilithWords } from '../../src/lilith-view.ts';
import { hasWords, searchNote } from '../../src/sorties-view.ts';
import { Language } from './language.ts';
import { RequestError, Session } from './session.ts';
import { ThemeService } from './theme.ts';
import { Panel } from './ui.ts';

/** The facts change when the owner or Misato writes one: read them as often as the old page's feed did. */
const POLL_MS = 15_000;

/**
 * F-130-T11: Lilith on /full, moved from the old dashboard: the owner's facts from GET /api/memory, each with who
 * wrote it, Edit (in place, not a browser prompt), Forget (asked twice; the history is kept), the Shareable switch
 * (off is local-only) and its history; a field to add a fact; Instrumentality's three newest summaries. Every change is the owner's and
 * goes through the service's memory routes, which keep it in the fact's history. Rows and words in src/lilith-view.ts.
 */
@Component({
  selector: 'nerv-lilith-panel',
  imports: [Panel, BxButton, BxDisclosure, BxInput, BxToggle],
  template: `
    <nerv-panel [heading]="w().title" headingId="dash-lilith" id="lilith">
      <span panel-meta class="meta">{{ w().count(facts().length) }}</span>
      @if (failure()) {
        <p class="warn" role="status" data-testid="li-failed">{{ failure() }}</p>
      }
      @if (find().trim()) {
        <p class="meta" data-testid="li-find">{{ found() }}</p>
      }
      @for (f of shown(); track f.id) {
        <div class="fact" [attr.data-fact]="f.id">
          @if (editing() === f.id) {
            <form class="row" (submit)="$event.preventDefault(); saveEdit(f.id)">
              <label class="sr-only" [for]="'li-edit-' + f.id">{{ w().editLabel }}</label>
              <bx-input [inputId]="'li-edit-' + f.id" [(value)]="draftEdit" />
              <bx-button type="submit" size="sm" data-testid="li-save">{{ w().save }}</bx-button>
              <bx-button variant="ghost" size="sm" (pressed)="editing.set('')">{{ w().cancel }}</bx-button>
            </form>
          } @else {
            <p class="row">
              <span>{{ f.text }}</span> <span class="meta">{{ f.origin }}</span>
            </p>
          }
          <div class="row actions">
            <bx-button variant="secondary" size="sm" data-testid="li-edit" (pressed)="startEdit(f.id, f.text)">
              {{ w().edit }}
            </bx-button>
            @if (forgetting() === f.id) {
              <bx-button variant="danger" size="sm" data-testid="li-forget-sure" (pressed)="forget(f.id)">
                {{ w().forgetSure }}
              </bx-button>
              <bx-button variant="ghost" size="sm" (pressed)="forgetting.set('')">{{ w().cancel }}</bx-button>
            } @else {
              <bx-button variant="danger" size="sm" data-testid="li-forget" (pressed)="forgetting.set(f.id)">
                {{ w().forget }}
              </bx-button>
            }
            <bx-toggle data-testid="li-share" [checked]="f.shareable" (checkedChange)="share(f.id, $event)">
              {{ w().shareable }}
            </bx-toggle>
          </div>
          <bx-disclosure
            data-testid="li-history"
            [summary]="w().history"
            [open]="open() === f.id"
            (openChange)="toggleHistory(f.id, $event)"
          >
            <ul class="history" data-testid="li-history-list">
              @for (line of history(); track $index) {
                <li>{{ line }}</li>
              }
            </ul>
          </bx-disclosure>
        </div>
      } @empty {
        @if (read() && !facts().length) {
          <p class="meta" data-testid="li-empty">{{ w().none }}</p>
        }
      }
      <form class="row add" (submit)="$event.preventDefault(); add()">
        <label class="sr-only" for="li-new">{{ w().newFact }}</label>
        <bx-input inputId="li-new" [placeholder]="w().placeholder" [(value)]="draft" />
        <bx-button type="submit" size="sm" data-testid="li-remember">{{ w().remember }}</bx-button>
      </form>
      @if (episodes().length) {
        <h3 class="summaries">{{ w().summaries }}</h3>
        @for (e of episodes(); track $index) {
          <p class="meta">{{ e }}</p>
        }
      }
      <p class="meta note">{{ w().shareWhat }}</p>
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
      --bx-danger: var(--danger);
      /* text on the danger button: dark on the dark themes' bright status colours, light on the light theme's */
      --bx-on-status: var(--brand-fg);
      --bx-surface: var(--panel);
      --bx-surface-raised: var(--panel2);
      --bx-disclosure-fg: var(--accent);
      /* the fact fields (bx-input) paint these; Bricks resolves them on :root to its light base */
      --bx-control-bg: var(--bg);
      --bx-control-fg: var(--text);
      --bx-control-border: var(--border);
    }
    /* A phone or touch screen reads 16 px in every field, so iOS does not zoom in. */
    @media (max-width: 850px), (pointer: coarse) {
      :host {
        --bx-font-size-md: var(--control-font);
      }
    }
    .meta {
      margin: 0;
      font-size: 13px;
      color: var(--muted);
    }
    .warn {
      margin: 0 0 8px;
      font-size: 13px;
      color: var(--warn);
    }
    .fact {
      padding: 8px 0;
      border-bottom: 1px solid var(--border);
      overflow-wrap: anywhere;
    }
    .row {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      margin: 0;
      font-size: 14px;
    }
    .actions {
      justify-content: flex-start;
      margin-top: 6px;
    }
    form.row bx-input {
      flex: 1 1 12rem;
      min-width: 0;
    }
    .add {
      margin-top: 10px;
    }
    .history {
      margin: 6px 0 0;
      padding-left: 18px;
      font-size: 13px;
      color: var(--muted);
    }
    .summaries {
      margin: 12px 0 4px;
      font-size: 13px;
      font-weight: 600;
      color: var(--muted);
    }
    .note {
      margin-top: 8px;
    }
  `,
})
export class LilithPanel {
  private readonly session = inject(Session);
  private readonly language = inject(Language);
  private readonly theme = inject(ThemeService);
  protected readonly w = computed(() => lilithWords(this.language.lang(), this.theme.choice().theme === 'eva'));
  private readonly factsBody = signal<unknown>(null, { equal: sameValue });
  private readonly episodesBody = signal<unknown>(null, { equal: sameValue });
  private readonly historyBody = signal<unknown>(null);
  protected readonly read = signal(false);
  protected readonly failure = signal('');
  protected readonly draft = signal('');
  protected readonly draftEdit = signal('');
  protected readonly editing = signal('');
  protected readonly forgetting = signal('');
  protected readonly open = signal('');
  protected readonly facts = computed(() => lilithFacts(this.factsBody(), this.language.lang()));
  /** F-130-T42: the search in Sorties: only the facts with its words stay. */
  readonly find = input('');
  protected readonly shown = computed(() => this.facts().filter((f) => hasWords(f.text, this.find())));
  protected readonly found = computed(() => searchNote(this.find(), this.shown().length, this.language.lang()));
  protected readonly episodes = computed(() => lilithEpisodes(this.episodesBody(), this.language.lang()));
  protected readonly history = computed(() => lilithHistory(this.historyBody(), this.language.lang()));

  constructor() {
    void this.load();
    const timer = setInterval(() => void this.load(), POLL_MS);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }

  protected startEdit(id: string, text: string): void {
    this.forgetting.set('');
    this.draftEdit.set(text);
    this.editing.set(id);
  }

  protected async saveEdit(id: string): Promise<void> {
    const text = factText(this.draftEdit());
    if (!text) return this.failure.set(this.w().tooLong);
    if (await this.act(`memory/${id}`, { method: 'PUT', body: JSON.stringify({ text }) })) this.editing.set('');
  }

  protected async forget(id: string): Promise<void> {
    if (await this.act(`memory/${id}/forget`, { method: 'POST', body: '{}' })) this.forgetting.set('');
  }

  protected share(id: string, shareable: boolean): Promise<boolean> {
    return this.act(`memory/${id}/share`, { method: 'POST', body: JSON.stringify({ shareable }) });
  }

  protected async add(): Promise<void> {
    const text = factText(this.draft());
    if (!text) return this.failure.set(this.w().tooLong);
    if (await this.act('memory', { method: 'POST', body: JSON.stringify({ text }) })) this.draft.set('');
  }

  protected async toggleHistory(id: string, opened: boolean): Promise<void> {
    if (!opened) return this.open.set('');
    try {
      this.historyBody.set(await this.session.request(`memory/${id}/history`));
      this.open.set(id);
    } catch (e) {
      this.failure.set(e instanceof RequestError ? e.message : String(e));
    }
  }

  /** One change to the facts, then a fresh read; the history line of an open fact follows. */
  private async act(path: string, init: RequestInit): Promise<boolean> {
    try {
      await this.session.request(path, init);
      this.failure.set('');
      await this.load();
      if (this.open()) this.historyBody.set(await this.session.request(`memory/${this.open()}/history`));
      return true;
    } catch (e) {
      this.failure.set(e instanceof RequestError ? e.message : String(e));
      return false;
    }
  }

  private async load(): Promise<void> {
    try {
      const [facts, episodes] = await Promise.all([
        this.session.request('memory'),
        this.session.request('memory/episodes'),
      ]);
      this.factsBody.set(facts);
      this.episodesBody.set(episodes);
      this.read.set(true);
    } catch (e) {
      this.failure.set(e instanceof RequestError ? e.message : String(e));
    }
  }
}
