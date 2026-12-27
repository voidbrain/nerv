import { Component, DestroyRef, Injector, afterNextRender, computed, inject, output, signal } from '@angular/core';
import { BxCombobox, type ComboboxOption } from '@voidbrain/bricks/components';
import { isPath, type FoundAnywhere, type PlaceKind } from '../../src/database-view.ts';
import { databaseProblem } from './database-words.ts';
import type { FileAt } from './files-window.ts';
import { Language } from './language.ts';
import { Session } from './session.ts';

/** So many places are named; the others are counted. */
const NAMES = 3;
/** How long the owner stops typing before a search starts. */
const PAUSE_MS = 250;

/** F-174-T86: the field of the Database window that finds a database in all places, by its name or its path. */
@Component({
  selector: 'nerv-database-field',
  imports: [BxCombobox],
  template: `
    <p class="meta">
      <span aria-hidden="true">{{ t().dbOpen }}</span>
      <span role="status" data-testid="db-cut">{{ searching() ? t().dbSearching : (nothing() ?? '') + ' ' + cut() }}</span>
    </p>
    <bx-combobox
      data-testid="db-open"
      [ariaLabel]="t().dbOpen"
      [listboxLabel]="t().dbOpen"
      [placeholder]="t().dbOpenHint"
      [emptyText]="t().dbNoneAnywhere"
      [sortable]="false"
      [options]="anywhere()"
      [value]="chosen()"
      (valueChange)="openFound($event)"
      (focusin)="find('')"
      (input)="find($event)"
      (touch)="leave()"
    />
  `,
  styles: `
    :host {
      display: block;
      padding: 8px 8px 0;
    }
    .meta {
      display: flex;
      flex-wrap: wrap;
      gap: 0 8px;
      margin: 0;
      padding: 0 0 4px;
      font-size: inherit;
      color: var(--muted);
    }
  `,
})
export class DatabaseField {
  private readonly session = inject(Session);
  private readonly injector = inject(Injector);
  protected readonly t = inject(Language).t;
  readonly picked = output<FileAt>();

  /** F-174-T86: what the field that searches all places found, and for which words. */
  private readonly everywhere = signal<(FoundAnywhere & { text: string }) | null>(null);
  protected readonly searching = signal(false);
  protected readonly why = signal('');
  /** The words in the field. */
  private readonly typed = signal('');
  protected readonly chosen = signal('');
  private search = new AbortController();
  private soon: ReturnType<typeof setTimeout> | undefined;

  protected readonly anywhere = computed<ComboboxOption[]>(() => {
    const t = this.t();
    const found = this.everywhere();
    const groups: Record<PlaceKind, string> = {
      checkout: t.fwProjects,
      own: t.dbData,
      worktree: t.dbWorktrees,
      job: t.dbJobs,
    };
    // A line that cannot be picked: Bricks' combobox has no list to point a screen reader to without one.
    if (this.searching() ? !found : this.nothing() !== undefined)
      return [{ value: 'none', label: this.typed() || t.dbOpen, disabled: true }];
    return (found?.files ?? []).map(({ place, path, label, kind }) => ({
      value: JSON.stringify([place, path]),
      // The field keeps only what has the typed words in it, and a path is typed whole.
      label: kind ? path : found!.text,
      ...(label && { hint: label }),
      ...(kind && { group: groups[kind] }),
    }));
  });
  /** Why nothing is offered for the words typed; undefined when something is. */
  protected readonly nothing = computed(() => {
    const found = this.everywhere();
    if (this.why() || !found) return this.why() || undefined;
    const words = this.typed().toLowerCase();
    const some = found.files.some((f) => !f.kind || `${f.path}\n${f.label ?? ''}`.toLowerCase().includes(words));
    return some ? undefined : this.t().dbNoneAnywhere;
  });
  /** What the search did not reach, by name. */
  protected readonly cut = computed(() => {
    const t = this.t();
    const found = this.everywhere();
    if (!found?.unfinished.length) return found?.more ? t.dbMoreAnywhere : '';
    const names = found.unfinished.slice(0, NAMES).join(', ');
    const rest = found.unfinished.length - NAMES;
    const all = rest > 0 ? t.dbUnfinishedMore.replace('{names}', () => names).replace('{n}', String(rest)) : names;
    return t.dbUnfinished.replace('{names}', () => all);
  });

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      this.search.abort();
      clearTimeout(this.soon);
    });
  }

  /** Asks for all databases when the field is entered; for some words again only when not all of them came, or for a path. */
  protected find(typed: Event | string): void {
    const text = (typeof typed === 'string' ? typed : (typed.target as HTMLInputElement).value).trim();
    this.typed.set(text);
    clearTimeout(this.soon);
    const last = this.everywhere();
    const whole = !!last && !last.text && !last.more;
    if (text && whole && !isPath(text)) return;
    this.search.abort();
    this.search = new AbortController();
    this.why.set('');
    this.searching.set(true);
    this.soon = setTimeout(() => void this.ask(text, this.search.signal), text ? PAUSE_MS : 0);
  }
  private async ask(text: string, signal: AbortSignal): Promise<void> {
    try {
      const body = JSON.stringify({ text });
      const got = (await this.session.request('databases/find', { method: 'POST', body, signal })) as FoundAnywhere;
      if (!signal.aborted) this.everywhere.set({ ...got, text });
    } catch (e) {
      if (signal.aborted) return;
      this.everywhere.set(null);
      this.why.set(databaseProblem(this.t(), e, '', text));
    } finally {
      if (!signal.aborted) this.searching.set(false);
    }
  }
  /** What was found is old by the next time. */
  protected leave(): void {
    clearTimeout(this.soon);
    this.search.abort();
    this.searching.set(false);
    this.everywhere.set(null);
    this.why.set('');
  }
  protected openFound(value: string): void {
    if (!value) return;
    const [place, path] = JSON.parse(value) as [string, string];
    // The field takes the next words; Bricks' combobox keeps what was picked until it is told otherwise.
    this.chosen.set(value);
    afterNextRender(() => this.chosen.set(''), { injector: this.injector });
    this.leave();
    this.picked.emit({ place, path });
  }
}
