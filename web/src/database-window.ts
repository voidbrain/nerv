import {
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  input,
  linkedSignal,
  model,
  output,
  signal,
  untracked,
} from '@angular/core';
import { BxCodeView } from '@voidbrain/bricks/code-view';
import {
  BxBadge,
  BxButton,
  BxCombobox,
  BxDisclosure,
  BxSelect,
  BxTabs,
  BxToggle,
  type ComboboxOption,
} from '@voidbrain/bricks/components';
import {
  BxDataTable,
  type TableCell,
  type TableColumn,
  type TableRow,
  type TableSort,
} from '@voidbrain/bricks/patterns';
import {
  isPath,
  MAX_SQL,
  OWN_DATA,
  PAGE_ROWS,
  suggestions,
  type DatabaseCell,
  type DatabasePlace,
  type DatabaseTable,
  type FoundAnywhere,
  type FoundDatabases,
  type PlaceKind,
  type QueryResult,
  type ReadOnlyWhy,
  type WriteCard,
  type WriteResult,
} from '../../src/database-view.ts';
import { CODE_THEME } from './code-theme.ts';
import './code-worker.ts';
import { DatabaseWriteCard } from './database-write-card.ts';
import type { FileAt } from './files-window.ts';
import { folderOptions } from './folder-options.ts';
import { Language } from './language.ts';
import { RequestError, Session } from './session.ts';
import { TerminalOpener } from './terminal-opener.ts';

/** The window's folder while the owner has not picked where to look. */
export const NO_PLACE = 'database';
const MAX_OTHERS = 8;
type View = 'tables' | 'query';

/**
 * F-174-T18: the Database window. Two pickers name the place and the SQLite file; then its tables with their rows, a
 * hundred at a time, or a query with its result. The base decides what opens and that nothing is written
 * (src/database.ts); this only draws what it gets.
 */
@Component({
  selector: 'nerv-database-window',
  imports: [
    BxBadge,
    BxButton,
    BxCodeView,
    BxCombobox,
    BxDataTable,
    BxDisclosure,
    BxSelect,
    BxTabs,
    BxToggle,
    DatabaseWriteCard,
  ],
  template: `
    <div class="open">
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
    </div>
    <div class="bar">
      <bx-combobox
        class="place"
        data-testid="db-place"
        [ariaLabel]="t().dbPlace"
        [listboxLabel]="t().dbPlace"
        [placeholder]="t().dbPick"
        [emptyText]="t().foEmpty"
        [sortable]="false"
        [options]="placeOptions()"
        [value]="place() === none ? '' : place()"
        (valueChange)="pick($event, '')"
      />
      @if (found()?.files?.length) {
        <bx-select
          data-testid="db-file"
          [ariaLabel]="t().dbFile"
          [options]="fileOptions()"
          [value]="path()"
          (valueChange)="pick(place(), $event)"
        />
      }
      <bx-badge appearance="outline" [tone]="grant() ? 'warn' : 'neutral'" data-testid="db-badge">{{ grant() ? t().dbAllowed : t().tmReadOnly }}</bx-badge>
    </div>
    <p class="said" role="status" data-testid="db-note">{{ note() }}</p>
    @if (found()?.files?.length === 0) {
      <div class="bar" role="group" data-testid="db-others" [attr.aria-label]="t().dbOthers">
        @for (o of others(); track o.place + o.path) {
          <bx-button size="sm" (click)="pick(o.place, o.path)">{{ o.label }}</bx-button>
        }
        <bx-button size="sm" variant="ghost" (click)="toField()">{{ t().dbOpen }}</bx-button>
      </div>
    }
    @if (tables(); as all) {
      <div class="bar" data-testid="db-views">
        <bx-tabs #bar [tablistOnly]="true" [label]="t().dbViews" [tabs]="tabs()" [selected]="view()" (selectedChange)="view.set($event === 'query' ? 'query' : 'tables')" />
      </div>
      <div class="view" role="tabpanel" id="db-view" [attr.aria-labelledby]="bar.tabId(view())">
        @if (view() === 'tables') {
          <div class="split">
            <div class="list">
              <bx-data-table
                data-testid="db-tables"
                [label]="t().dbTables"
                [columns]="listColumns()"
                [rows]="listRows()"
                [selectable]="true"
                [selectedRow]="table()"
                (rowSelect)="show($event)"
              />
            </div>
            @if (shownTable(); as one) {
              <div class="rows">
                <bx-disclosure [summary]="t().dbColumns.replace('{name}', one.name)">
                  <bx-data-table [label]="t().dbColumns.replace('{name}', one.name)" [columns]="columnColumns()" [rows]="columnRows()" />
                </bx-disclosure>
                <div class="bar">
                  <span class="meta" data-testid="db-range">{{ range() }}</span>
                  <bx-button size="sm" data-testid="db-previous" [disabled]="busy() || !offset()" (click)="turn(-1)">{{ t().dbPrevious }}</bx-button>
                  <bx-button size="sm" data-testid="db-next" [disabled]="busy() || !page()?.more" (click)="turn(1)">{{ t().dbNext }}</bx-button>
                </div>
                @if (page(); as p) {
                  <div class="scroll">
                    <bx-data-table data-testid="db-rows" [label]="one.name" [columns]="heads(p, true)" [rows]="drawn(p, down())" (sortChange)="sorted($event, p)" />
                  </div>
                }
              </div>
            } @else {
              <p class="meta">{{ t().dbPickTable }}</p>
            }
          </div>
        } @else {
          <bx-code-view data-testid="db-editor" [label]="t().dbEditor" fileName="query.sql" [editable]="true" [code]="start()" (codeChange)="sql.set($event)" />
          <div class="bar">
            <bx-button size="sm" variant="primary" data-testid="db-run" [disabled]="busy()" (click)="run()">{{ t().dbRun }}</bx-button>
            @if (writable()) {
              <bx-toggle data-testid="db-allow" [(checked)]="writes" (checkedChange)="allows($event)">{{ t().dbAllow }}</bx-toggle>
            }
            <span class="said" role="status" data-testid="db-said">{{ said() }}</span>
          </div>
          @if (shownCard(); as c) {
            <nerv-database-write-card [card]="c" (run)="write(c)" (leave)="leaveCard()" />
          }
          @if (result(); as r) {
            <div class="scroll">
              <bx-data-table data-testid="db-result" [label]="t().dbResult" [columns]="heads(r, false)" [rows]="drawn(r, false)" />
            </div>
          }
        }
      </div>
    }
  `,
  styles: [
    CODE_THEME,
    `
      :host {
        display: flex;
        flex-direction: column;
        height: 100%;
        min-height: 0;
        container: database / inline-size;
        /* The size of Bricks' table, so that everything here has one. */
        font-size: var(--bx-font-size-sm);
        background: var(--panel);
        --bx-data-table-padding: 4px 8px;
      }
      .open {
        padding: 8px 8px 0;
      }
      .open p {
        display: flex;
        flex-wrap: wrap;
        gap: 0 8px;
        padding: 0 0 4px;
      }
      .bar {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 8px;
        padding: 8px;
      }
      .place {
        flex: 1 1 200px;
        min-width: 0;
        max-width: 400px;
      }
      .bar bx-select {
        min-width: 0;
        max-width: 100%;
      }
      .said,
      .meta {
        margin: 0;
        font-size: inherit;
        color: var(--muted);
      }
      p {
        padding: 0 8px;
      }
      .view {
        display: flex;
        flex-direction: column;
        flex: 1;
        min-height: 0;
      }
      .split {
        display: grid;
        grid-template-columns: minmax(160px, 1fr) minmax(0, 3fr);
        flex: 1;
        min-height: 0;
      }
      .list,
      .scroll {
        min-height: 0;
        overflow: auto;
      }
      .list {
        border-inline-end: 1px solid var(--border);
      }
      .rows {
        display: flex;
        flex-direction: column;
        min-width: 0;
        min-height: 0;
        overflow: auto;
      }
      .rows bx-disclosure {
        padding: 8px 8px 0;
      }
      .rows .meta {
        flex: 1;
      }
      .scroll {
        flex: 1;
      }
      bx-code-view {
        flex: 0 0 30%;
        min-block-size: 96px;
        border-inline: 0;
        border-radius: 0;
      }
      @container database (max-width: 559.98px) {
        .split {
          grid-template-columns: minmax(0, 1fr);
          grid-template-rows: auto minmax(0, 1fr);
        }
        .list {
          max-block-size: 240px;
          border-inline-end: 0;
          border-block-end: 1px solid var(--border);
        }
      }
    `,
  ],
})
export class DatabaseWindow {
  private readonly session = inject(Session);
  private readonly injector = inject(Injector);
  protected readonly t = inject(Language).t;
  readonly place = input.required<string>();
  /** Empty while no database is picked. */
  readonly path = input.required<string>();
  /** The place and the database the owner picked. */
  readonly open = output<FileAt>();

  protected readonly none = NO_PLACE;
  private readonly opener = inject(TerminalOpener);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly places = signal<DatabasePlace[]>([]);
  /** F-174-T92: where this folder has no database, those of the folders open in the other windows. */
  protected readonly others = signal<(FileAt & { label: string })[]>([]);
  protected readonly found = signal<FoundDatabases | null>(null);
  protected readonly tables = signal<DatabaseTable[] | null>(null);
  protected readonly view = signal<View>('tables');
  protected readonly note = signal('');
  protected readonly busy = signal(false);
  protected readonly table = signal<string | null>(null);
  protected readonly page = signal<QueryResult | null>(null);
  protected readonly offset = signal(0);
  protected readonly down = signal(false);
  private sort: string | undefined;
  protected readonly said = signal('');
  protected readonly result = signal<QueryResult | null>(null);
  /** What the editor holds; the page keeps it, since Bricks draws the window anew between a wide and a narrow page. */
  readonly sql = model('');
  /** What the editor starts with when it is drawn. */
  protected readonly start = signal('');
  /** F-174-T86: what the field that searches all places found, and for which words. */
  private readonly everywhere = signal<(FoundAnywhere & { text: string }) | null>(null);
  protected readonly searching = signal(false);
  protected readonly why = signal('');
  /** The words in the field. */
  private readonly typed = signal('');
  protected readonly chosen = signal('');
  private search = new AbortController();
  private soon: ReturnType<typeof setTimeout> | undefined;
  /** Ends what is still asked when the window closes or something else is picked. */
  private asking = new AbortController();

  protected readonly tabs = computed(() => [
    { id: 'tables', label: this.t().dbTables, controls: 'db-view' },
    { id: 'query', label: this.t().dbQuery, controls: 'db-view' },
  ]);
  /** F-174-T82: NERV's own data has no switch at all; the base refuses it too. */
  protected readonly writable = computed(() => this.place() !== OWN_DATA && !this.locked());
  /** Why the base lets nobody write here. */
  private readonly locked = signal<ReadOnlyWhy | ''>('');
  protected readonly writes = signal(false);
  /** What the base gave for the switch: for this database, this sign-in and this window. */
  protected readonly grant = signal('');
  /** Gone for good with the text it was made for: the same text again needs a new one. */
  private readonly card = linkedSignal<string, WriteCard | null>({ source: () => this.sql(), computation: () => null });
  /** Another text in the editor is another statement. */
  protected readonly shownCard = computed(() => (this.card()?.sql === this.sql() ? this.card() : null));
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
  /** No list has a place that only a path leads to, such as Documents. */
  private readonly unlisted = computed(
    () => this.place() !== NO_PLACE && !!this.places().length && !this.places().some((p) => p.id === this.place()),
  );
  protected readonly placeOptions = computed(() => {
    const places = this.places().map((p) => ({
      id: p.id,
      label: p.id === OWN_DATA ? this.t().dbData : (p.label ?? p.id),
    }));
    const listed = this.unlisted() ? [{ id: this.place(), label: nameOf(this.place()) }, ...places] : places;
    return folderOptions(listed, this.opener, this.t(), this.place());
  });
  protected readonly fileOptions = computed(() => [
    ...(this.path() ? [] : [{ value: '', label: this.t().dbPickFile }]),
    ...(this.found()?.files ?? []).map((f) => ({ value: f, label: f })),
  ]);
  protected readonly shownTable = computed(() => this.tables()?.find((x) => x.name === this.table()));
  protected readonly listColumns = computed<TableColumn[]>(() => [
    { id: 'name', label: this.t().dbName },
    { id: 'rows', label: this.t().dbRows, align: 'end' },
  ]);
  protected readonly listRows = computed<TableRow[]>(() =>
    (this.tables() ?? []).map((x) => ({
      id: x.name,
      cells: { name: x.name, rows: x.kind === 'view' ? this.t().dbView : x.rows === undefined ? '' : count(x) },
    })),
  );
  protected readonly columnColumns = computed<TableColumn[]>(() => [
    { id: 'name', label: this.t().dbColumn },
    { id: 'type', label: this.t().dbType },
    { id: 'key', label: this.t().dbKey },
  ]);
  protected readonly columnRows = computed<TableRow[]>(() =>
    (this.shownTable()?.columns ?? []).map((c) => ({
      id: c.name,
      cells: {
        name: c.name,
        type: c.type,
        key: [c.key ? this.t().dbPrimary : '', c.to ? `→ ${c.to}` : ''].filter(Boolean).join(', '),
      },
    })),
  );
  protected readonly range = computed(() => {
    const p = this.page();
    if (!p) return '';
    if (!p.rows.length) return this.t().dbNoRows;
    const one = this.shownTable();
    const words = one?.rows === undefined ? this.t().dbRangeOpen : this.t().dbRange.replace('{n}', count(one));
    return words.replace('{from}', String(this.offset() + 1)).replace('{to}', String(this.offset() + p.rows.length));
  });

  constructor() {
    void this.read<{ places: DatabasePlace[] }>('databases').then((got) => got && this.places.set(got.places));
    // This one first: it ends what was asked before, the search too.
    effect(() => {
      const [place, path] = [this.place(), this.path()];
      untracked(() => void this.connect(place, path));
    });
    effect(() => {
      const place = this.place();
      untracked(() => void this.look(place));
    });
    const closed = () => this.readOnly();
    addEventListener('pagehide', closed);
    let left = false;
    let offers: { dispose(): void } | undefined;
    void suggestIn(() => this.tables() ?? []).then((made) => {
      if (left) made.dispose();
      else offers = made;
    });
    inject(DestroyRef).onDestroy(() => {
      left = true;
      offers?.dispose();
      this.asking.abort();
      this.search.abort();
      clearTimeout(this.soon);
      this.readOnly();
      removeEventListener('pagehide', closed);
    });
    effect(() => {
      if (this.view() === 'query') this.start.set(untracked(this.sql));
    });
  }

  protected pick(place: string, path: string): void {
    if (place === this.place() && path === this.path()) return;
    this.open.emit({ place, path });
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
      this.why.set(this.problem(e, text));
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
    this.pick(place, path);
  }

  private async look(place: string): Promise<void> {
    this.found.set(null);
    this.others.set([]);
    this.note.set('');
    if (place === NO_PLACE) return;
    if (!SEARCHED.test(place)) return this.found.set({ files: [this.path()], more: false });
    this.note.set(this.t().dbSearching);
    const got = await this.read<FoundDatabases>('databases/files', { place });
    if (!got || place !== this.place()) return;
    this.found.set(got);
    this.note.set(got.more ? this.t().dbMoreFiles : got.files.length ? '' : this.t().dbNone);
    // The only one needs no second choice.
    if (!this.path() && got.files.length === 1) this.pick(place, got.files[0]!);
    if (!got.files.length) await this.lookBeside(place);
  }
  /** One after another: the base reads two at a time. What cannot be read is not offered. */
  private async lookBeside(place: string): Promise<void> {
    for (const id of new Set(this.opener.use().open)) {
      const other = `project:${id}`;
      if (other === place) continue;
      try {
        const body = JSON.stringify({ place: other });
        const got = (await this.session.request('databases/files', { method: 'POST', body })) as FoundDatabases;
        if (place !== this.place()) return;
        const found = got.files.map((path) => ({ place: other, path, label: [path, ...id.split('/')].join(' · ') }));
        this.others.update((all) => [...all, ...found].slice(0, MAX_OTHERS));
      } catch {
        if (place !== this.place()) return;
      }
      if (this.others().length === MAX_OTHERS) return;
    }
  }
  protected toField(): void {
    this.host.querySelector<HTMLElement>('[data-testid="db-open"] input')?.focus();
  }

  private async connect(place: string, path: string): Promise<void> {
    this.asking.abort();
    this.asking = new AbortController();
    this.readOnly();
    this.tables.set(null);
    this.table.set(null);
    this.page.set(null);
    this.result.set(null);
    this.said.set('');
    this.busy.set(false);
    if (!path) return;
    const got = await this.read<{ tables: DatabaseTable[]; why?: ReadOnlyWhy }>('databases/tables', { place, path });
    if (!got || place !== this.place() || path !== this.path()) return;
    this.locked.set(got.why ?? '');
    this.tables.set(got.tables);
  }

  protected show(table: string): void {
    this.sort = undefined;
    this.down.set(false);
    this.page.set(null);
    this.table.set(table);
    void this.rows(0);
  }
  protected turn(by: 1 | -1): void {
    void this.rows(Math.max(0, this.offset() + by * PAGE_ROWS));
  }
  protected sorted(sort: TableSort | null, page: QueryResult): void {
    this.sort = sort ? page.columns[Number(sort.column)] : undefined;
    this.down.set(sort?.direction === 'descending');
    void this.rows(0);
  }
  private async rows(offset: number): Promise<void> {
    const table = this.table();
    this.busy.set(true);
    const sort = this.sort === undefined ? {} : { sort: this.sort, down: this.down() };
    const at = { place: this.place(), path: this.path() };
    const got = await this.read<QueryResult>('databases/rows', { ...at, table, offset, ...sort });
    if (table !== this.table() || at.path !== this.path()) return;
    this.busy.set(false);
    if (!got) return;
    this.offset.set(offset);
    this.page.set(got);
  }

  protected async run(): Promise<void> {
    if (!this.sql().trim() || this.busy()) return;
    if (this.sql().length > MAX_SQL) return this.said.set(this.t().dbLong);
    this.busy.set(true);
    this.result.set(null);
    this.card.set(null);
    this.said.set(this.t().dbRunning);
    const { signal } = this.asking;
    try {
      const body = JSON.stringify({ place: this.place(), path: this.path(), sql: this.sql() });
      const got = (await this.session.request('databases/query', { method: 'POST', body, signal })) as QueryResult;
      if (signal.aborted) return;
      this.result.set(got);
      const t = this.t();
      const n = got.rows.length;
      const found = (got.more ? t.dbCut : n === 1 ? t.dbFoundOne : t.dbFound).replace('{n}', String(n));
      this.said.set(`${found} · ${t.dbTook.replace('{ms}', String(got.ms))}`);
    } catch (e) {
      if (signal.aborted) return;
      const { dbCheckout, dbPhone } = this.t();
      const why = { primary: dbCheckout, phone: dbPhone, own: '' }[this.locked() || 'own'];
      if (!(e instanceof RequestError && e.code === 'write')) this.said.set(this.problem(e));
      else if (!this.writable()) this.said.set(why || this.problem(e));
      else if (this.grant()) await this.plan(this.sql(), signal);
      else this.said.set(this.t().dbAsk);
    } finally {
      if (!signal.aborted) this.busy.set(false);
    }
  }

  protected async allows(on: boolean): Promise<void> {
    if (!on) return this.readOnly();
    const { signal } = this.asking;
    this.said.set('');
    try {
      const { grant } = (await this.send('allow', {})) as { grant: string };
      // Turned off, or another database, while the base answered.
      if (signal.aborted || !this.writes()) this.deny(grant);
      else this.grant.set(grant);
    } catch (e) {
      if (signal.aborted) return;
      this.writes.set(false);
      this.said.set(this.problem(e));
    }
  }
  private readOnly(): void {
    if (this.grant()) this.deny(this.grant());
    this.grant.set('');
    this.writes.set(false);
    this.card.set(null);
  }
  /** Also as the page goes; when it does not arrive, the base forgets the switch by itself. */
  private deny(grant: string): void {
    const body = JSON.stringify({ grant });
    this.session.request('databases/deny', { method: 'POST', body, keepalive: true }).catch(() => {});
  }
  private send(what: string, value: object, signal?: AbortSignal): Promise<unknown> {
    const body = JSON.stringify({ place: this.place(), path: this.path(), ...value });
    return this.session.request(`databases/${what}`, { method: 'POST', body, ...(signal && { signal }) });
  }
  private async plan(sql: string, signal: AbortSignal): Promise<void> {
    try {
      const card = (await this.send('plan', { grant: this.grant(), sql }, signal)) as WriteCard;
      if (signal.aborted) return;
      // Another text was typed while the base looked at this one.
      if (sql !== this.sql()) return void this.said.set('');
      this.card.set(card);
      this.said.set(this.t().dbCardWaits);
    } catch (e) {
      if (!signal.aborted) this.refusedWrite(e);
    }
  }
  protected leaveCard(): void {
    this.card.set(null);
    this.said.set(this.t().dbCardLeft);
  }
  protected async write({ card, sql }: WriteCard): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.card.set(null);
    this.said.set(this.t().dbRunning);
    const { signal } = this.asking;
    try {
      // Not ended with the window: it runs to its end once it is clicked.
      const got = (await this.send('write', { grant: this.grant(), card, sql })) as WriteResult;
      if (signal.aborted) return;
      if (got.columns.length) this.result.set(got);
      const t = this.t();
      const changed = got.changed === 1 ? t.dbChangedOne : t.dbChanged.replace('{n}', String(got.changed));
      this.said.set(`${changed} · ${t.dbTook.replace('{ms}', String(got.ms))}`);
      this.table.set(null);
      this.page.set(null);
      const now = await this.read<{ tables: DatabaseTable[] }>('databases/tables', {
        place: this.place(),
        path: this.path(),
      });
      if (now && !signal.aborted) this.tables.set(now.tables);
    } catch (e) {
      if (!signal.aborted) this.refusedWrite(e);
    } finally {
      if (!signal.aborted) this.busy.set(false);
    }
  }
  private refusedWrite(e: unknown): void {
    const code = e instanceof RequestError ? e.code : undefined;
    if (code === 'not-allowed') {
      this.grant.set('');
      this.writes.set(false);
    }
    this.said.set(code === 'slow' ? this.t().dbWriteSlow : this.problem(e));
  }

  /** Undefined when it could not be read: the note says why. */
  private async read<T>(path: string, asked?: object): Promise<T | undefined> {
    const { signal } = this.asking;
    try {
      const init = asked && { method: 'POST', body: JSON.stringify(asked), signal };
      const got = (await this.session.request(path, init)) as T;
      if (path !== 'databases') this.note.set('');
      return got;
    } catch (e) {
      if (!signal.aborted) this.note.set(this.problem(e));
      return undefined;
    }
  }
  private problem(e: unknown, asked?: string): string {
    const t = this.t();
    const status = e instanceof RequestError ? e.status : 0;
    if (!status) return t.tmOffline;
    const known: Record<string, string> = {
      write: t.dbWrite,
      closed: t.dbClosed,
      using: t.dbUsing,
      never: t.dbNever,
      primary: t.dbCheckout,
      phone: t.dbPhone,
      long: t.dbLong,
      unnoted: t.dbUnnoted,
      'not-allowed': t.dbNotAllowed,
      'no-card': t.dbNoCard,
      changed: t.dbOther,
      several: t.dbSeveral,
      slow: t.dbSlow,
      busy: t.dbBusy,
      'no-database': t.dbNoDatabase,
      'not-shown': asked === undefined ? t.fwNotShown : t.dbNotOpened,
      gone: t.fwGone,
      unread: t.fwUnread,
      off: t.tmSignIn,
    };
    const words = known[(e as RequestError).code ?? ''] ?? (e as Error).message;
    const name = (asked ?? this.path()).replace(/["']$/, '').split('/').at(-1);
    return words.replace('{name}', () => name || t.dbTitle);
  }

  protected heads(of: QueryResult, sortable: boolean): TableColumn[] {
    return of.columns.map((label, i) => ({ id: String(i), label, sortable, nowrap: true }));
  }
  /** Bricks' table sorts what it holds; with its place as each cell's value a row stays where the database put it. */
  protected drawn(of: QueryResult, down: boolean): TableRow[] {
    return of.rows.map((cells, n) => ({
      id: String(n),
      cells: Object.fromEntries(cells.map((c, i) => [String(i), this.cell(c)])),
      sort: Object.fromEntries(cells.map((_, i) => [String(i), down ? -n : n])),
    }));
  }
  private cell(value: DatabaseCell): TableCell {
    if (value === null) return 'NULL';
    if (typeof value === 'object') return this.t().dbBlob.replace('{n}', String(value.blob));
    return value.length > SHOWN ? { kind: 'text', label: `${value.slice(0, SHOWN)}…`, hint: value } : value;
  }
}

/** So many places are named; the others are counted. */
const NAMES = 3;
/** How long the owner stops typing before a search starts. */
const PAUSE_MS = 250;
/** The places that are searched; one of the Files window beside them opens one file, by its path. */
const SEARCHED = /^(?:nerv$|project:)/;
const nameOf = (place: string): string => {
  const name = place.replace(/^project:/, '');
  return name === 'home' ? '~' : name === place ? name.charAt(0).toUpperCase() + name.slice(1) : name;
};
/** The longest text a cell shows; the rest is its hint. */
const SHOWN = 120;
const count = (x: DatabaseTable): string => `${x.rows}${x.more ? '+' : ''}`;

/** Offers names in the editor through Monaco, which Bricks' code view loads and draws the list of. */
async function suggestIn(tables: () => readonly DatabaseTable[]): Promise<{ dispose(): void }> {
  // All its features before its first use, as Bricks does: what is loaded later does not reach an editor any more.
  const [{ languages }] = await Promise.all([
    import('monaco-editor/editor/editor.api'),
    import('monaco-editor/features/register.all'),
  ]);
  const kinds = {
    table: languages.CompletionItemKind.Struct,
    column: languages.CompletionItemKind.Field,
    keyword: languages.CompletionItemKind.Keyword,
  };
  return languages.registerCompletionItemProvider('sql', {
    triggerCharacters: ['.', ' '],
    provideCompletionItems: (model, at) => {
      const word = model.getWordUntilPosition(at);
      const range = {
        startLineNumber: at.lineNumber,
        endLineNumber: at.lineNumber,
        startColumn: word.startColumn,
        endColumn: word.endColumn,
      };
      const before = model.getValueInRange({
        startLineNumber: 1,
        startColumn: 1,
        endLineNumber: at.lineNumber,
        endColumn: at.column,
      });
      return {
        suggestions: suggestions(before, model.getValue(), tables()).map((s, i) => ({
          label: s.label,
          kind: kinds[s.kind],
          insertText: s.insert,
          ...(s.detail && { detail: s.detail }),
          sortText: String(i).padStart(5, '0'),
          range,
        })),
      };
    },
  });
}
