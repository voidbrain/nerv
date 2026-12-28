import {
  Component,
  DestroyRef,
  ElementRef,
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
import { BxBadge, BxButton, BxCombobox, BxDisclosure, BxSelect, BxTabs, BxToggle } from '@voidbrain/bricks/components';
import { BxDataTable, type TableSort } from '@voidbrain/bricks/patterns';
import {
  MAX_SQL,
  OWN_DATA,
  PAGE_ROWS,
  type DatabasePlace,
  type DatabaseTable,
  type FoundAnywhere,
  type FoundDatabases,
  type QueryResult,
  type ReadOnlyWhy,
  type WriteCard,
  type WriteResult,
} from '../../src/database-view.ts';
import './code-worker.ts';
import { DatabaseConnectionsList } from './database-connections.ts';
import { DatabaseDiagram } from './database-diagram.ts';
import { DatabaseField } from './database-field.ts';
import { suggestIn } from './database-suggestions.ts';
import * as dbWords from './database-words.ts';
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
    DatabaseConnectionsList,
    DatabaseDiagram,
    DatabaseField,
    DatabaseWriteCard,
  ],
  template: `
    <nerv-database-field (picked)="pick($event.place, $event.path)" />
    <nerv-database-connections (open)="openSaved($event)" />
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
        @if (view() === 'tables') {
          <bx-button size="sm" data-testid="db-diagram" [on]="diagram()" (onChange)="diagram.set(!!$event)">{{ t().dbDiagram }}</bx-button>
        }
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
            @if (diagram()) {
              <nerv-database-diagram [tables]="all" (picked)="show($event)" (closed)="diagram.set(false)" />
            } @else if (shownTable(); as one) {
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
                    <bx-data-table data-testid="db-rows" [label]="one.name" [columns]="heads(p, true)" [rows]="drawn(t(), p, down())" (sortChange)="sorted($event, p)" />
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
              <bx-data-table data-testid="db-result" [label]="t().dbResult" [columns]="heads(r, false)" [rows]="drawn(t(), r, false)" />
            </div>
          }
        }
      </div>
    }
  `,
  styles: [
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
  protected readonly t = inject(Language).t;
  readonly place = input.required<string>();
  /** Empty while no database is picked. */
  readonly path = input.required<string>();
  /** The place and the database the owner picked. */
  readonly open = output<FileAt>();

  protected readonly none = NO_PLACE;
  protected readonly heads = dbWords.heads;
  protected readonly drawn = dbWords.drawn;
  private readonly opener = inject(TerminalOpener);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly places = signal<DatabasePlace[]>([]);
  /** F-174-T92: where this folder has no database, those of the folders open in the other windows. */
  protected readonly others = signal<(FileAt & { label: string })[]>([]);
  protected readonly found = signal<FoundDatabases | null>(null);
  protected readonly tables = signal<DatabaseTable[] | null>(null);
  protected readonly view = signal<View>('tables');
  protected readonly diagram = signal(false);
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
  /** No list has a place that only a path leads to, such as Documents. */
  private readonly unlisted = computed(
    () => this.place() !== NO_PLACE && !!this.places().length && !this.places().some((p) => p.id === this.place()),
  );
  protected readonly placeOptions = computed(() => {
    const places = this.places().map((p) => ({
      id: p.id,
      label: p.id === OWN_DATA ? this.t().dbData : (p.label ?? p.id),
    }));
    const listed = this.unlisted() ? [{ id: this.place(), label: dbWords.nameOf(this.place()) }, ...places] : places;
    return folderOptions(listed, this.opener, this.t(), this.place());
  });
  protected readonly fileOptions = computed(() => [
    ...(this.path() ? [] : [{ value: '', label: this.t().dbPickFile }]),
    ...(this.found()?.files ?? []).map((f) => ({ value: f, label: f })),
  ]);
  protected readonly shownTable = computed(() => this.tables()?.find((x) => x.name === this.table()));
  protected readonly listColumns = computed(() => dbWords.tableListColumns(this.t()));
  protected readonly listRows = computed(() => dbWords.tableListRows(this.t(), this.tables() ?? []));
  protected readonly columnColumns = computed(() => dbWords.columnListColumns(this.t()));
  protected readonly columnRows = computed(() => dbWords.columnListRows(this.t(), this.shownTable()));
  protected readonly range = computed(() => {
    const p = this.page();
    if (!p) return '';
    if (!p.rows.length) return this.t().dbNoRows;
    const one = this.shownTable();
    const words = one?.rows === undefined ? this.t().dbRangeOpen : this.t().dbRange.replace('{n}', dbWords.count(one));
    return words.replace('{from}', String(this.offset() + 1)).replace('{to}', String(this.offset() + p.rows.length));
  });

  constructor() {
    void this.read<{ places: DatabasePlace[] }>('databases').then((got) => got && this.places.set(got.places));
    // This one first: it ends what was asked before.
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

  /** F-174-T79: a saved file opens by its path, under the rules of the field. */
  protected async openSaved(path: string): Promise<void> {
    const got = await this.read<FoundAnywhere>('databases/find', { text: path }, path);
    if (got?.files[0]) this.pick(got.files[0].place, got.files[0].path);
  }

  private async look(place: string): Promise<void> {
    this.found.set(null);
    this.others.set([]);
    this.note.set('');
    if (place === NO_PLACE) return;
    if (!dbWords.SEARCHED.test(place)) return this.found.set({ files: [this.path()], more: false });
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
    this.diagram.set(false);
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
    this.diagram.set(false);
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
      if (!(e instanceof RequestError && e.code === 'write'))
        this.said.set(dbWords.databaseProblem(this.t(), e, this.path()));
      else if (!this.writable())
        this.said.set(
          dbWords.lockedWords(this.t(), this.locked()) || dbWords.databaseProblem(this.t(), e, this.path()),
        );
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
      this.said.set(dbWords.databaseProblem(this.t(), e, this.path()));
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
    this.said.set(code === 'slow' ? this.t().dbWriteSlow : dbWords.databaseProblem(this.t(), e, this.path()));
  }

  /** Undefined when it could not be read: the note says why. */
  private async read<T>(path: string, asked?: object, name?: string): Promise<T | undefined> {
    const { signal } = this.asking;
    try {
      const init = asked && { method: 'POST', body: JSON.stringify(asked), signal };
      const got = (await this.session.request(path, init)) as T;
      if (path !== 'databases') this.note.set('');
      return got;
    } catch (e) {
      if (!signal.aborted) this.note.set(dbWords.databaseProblem(this.t(), e, this.path(), name));
      return undefined;
    }
  }
}
