import { Component, computed, DestroyRef, inject, input, model, output, signal } from '@angular/core';
import {
  BxDialog,
  BxInput,
  BxSearchPopover,
  BxSelect,
  BxStepCard,
  type SearchResultRef,
  type StepCardItem,
} from '@voidbrain/bricks/components';
import {
  isIdQuery,
  SEARCH_FIELDS,
  SEARCH_KINDS,
  searchMarks,
  type LiveIndexSearchView,
  type SearchHit,
} from '../../src/live-index.ts';
import { repoMark, type RepoName } from '../../src/workshop-cards.ts';
import type { WorkshopArea } from '../../src/workshop-areas.ts';
import { stepStateWord, stepStateWords } from '../../src/step-state.ts';
import { Language } from './language.ts';
import { Session } from './session.ts';
import { WorkshopStatus } from './workshop-status.ts';
import { underDialog } from './summary-panel.ts';

/** Waits this long after the last key before asking the index. */
const TYPE_PAUSE_MS = 300;

/** How bx-step-card draws each state of a hit; the words say which it is. */
const CARD_STATE = {
  ready: 'available',
  'to verify': 'available',
  waiting: 'locked',
  blocked: 'blocked',
  done: 'done',
} as const satisfies Record<NonNullable<SearchHit['state']>, StepCardItem['state']>;

/** F-178-T17: a step the search found, as bx-step-card draws it in the popover and under the views. */
function stepItem(h: SearchHit, repos: readonly RepoName[], t: ReturnType<Language['t']>): StepCardItem {
  const r = repoMark(repos, h.ref.split(':')[0]!);
  return {
    id: h.ref,
    title: h.title,
    projectLabel: r.name,
    ...(r.mark === r.name ? {} : { projectMark: r.mark }),
    ...(h.state ? { state: CARD_STATE[h.state], stateWord: stepStateWord(h.state, stepStateWords(t)) } : {}),
    ...(h.remainingHours === null ? {} : { meta: `${h.remainingHours} ${t.wgHours}` }),
  };
}

/** F-169-T05: what a search found, for the card to filter its views with; null when the box is empty. */
export interface SearchFound {
  query: string;
  hits: SearchHit[];
}

/**
 * F-169-T01: the search box of Work across projects: open records and steps of every project by their text, through
 * the live index's `search` (coordinator:F-036, `GET /api/live-index/search`).
 * F-169-T05 (owner, #1064): the answer filters the Workshop's own views and areas in place, so the box only asks and
 * says how it went, on one line that keeps its height (the page never jumps); scope chips narrow the kinds and fields.
 */
@Component({
  selector: 'nerv-live-index-search',
  imports: [BxInput, BxSearchPopover, BxSelect],
  template: `
    <div class="search" role="search" data-testid="li-search">
      <bx-search-popover
        [kinds]="popKinds()"
        [results]="results()"
        [query]="query()"
        (queryChange)="onQuery($event)"
        [fields]="popFields()"
        [fieldsOn]="fieldOn()"
        (fieldsOnChange)="setFields($event)"
        [projects]="popProjects()"
        [projectsOn]="projectsOn()"
        (projectsOnChange)="setProjects($event)"
        [ariaLabel]="t().liSearch"
        [placeholder]="t().liSearchHint"
        [listboxLabel]="t().liSearchResults"
        [fieldsLabel]="t().liSearchFields"
        [projectsLabel]="t().liSearchProjects"
        [moreLabel]="t().liSearchMoreRow"
        [emptyText]="busy() ? t().liSearching : noneWords()"
        (resultOpen)="openResult($event)"
      />
      <div class="chips" role="group" [attr.aria-label]="t().liSearchScope">
        @for (k of kinds; track k) {
          <button
            type="button"
            class="chip"
            [attr.data-testid]="'li-search-kind-' + k"
            [attr.aria-pressed]="kindOn().includes(k)"
            [disabled]="kindOn().length === 1 && kindOn().includes(k)"
            (click)="toggle(kindOn, k)"
          >
            {{ kindLabel(k) }}
          </button>
        }
      </div>
      <!-- The page's filters follow the chips on the same line. -->
      <ng-content />
      <div role="status" aria-live="polite" class="meta" data-testid="li-search-status">
        @if (busy()) {
          {{ t().liSearching }}
        } @else if (view(); as v) {
          @if (v.state === 'missing') {
            <span class="warn">{{ v.reason }}</span>
          } @else if (!v.hits.length) {
            {{ noneWords() }}
          } @else {
            {{
              shownCount() !== null && shownCount()! > v.hits.length
                ? t().liSearchFoundExpanded.replace('{n}', '' + v.hits.length).replace('{m}', '' + shownCount())
                : t().liSearchFound.replace('{n}', '' + v.hits.length)
            }}
            @if (v.truncated) {
              {{ t().liSearchMore }}
            }
            @if (v.skipped.length) {
              {{ t().liSearchSkipped }} {{ v.skipped.join(', ') }}
            }
          }
        }
      </div>
      @if (offer()) {
        <div class="new-record">
          @if (!drafting()) {
            <button type="button" class="chip" data-testid="li-new-record" (click)="startDraft()">
              {{ t().liNewRecord }}
            </button>
          } @else {
            <div class="new-form">
              <label for="li-new-record-repo">{{ t().liNewRecordProject }}</label>
              <bx-select
                selectId="li-new-record-repo"
                [options]="repoOptions()"
                [value]="draftRepo()"
                (valueChange)="draftRepo.set($event)"
              />
              <label for="li-new-record-title">{{ t().liNewRecordTitle }}</label>
              <bx-input inputId="li-new-record-title" [value]="draftTitle()" (valueChange)="draftTitle.set($event)" />
              <button
                type="button"
                class="chip"
                data-testid="li-new-record-send"
                [disabled]="!draftRepo() || !!prWaits()"
                (click)="sendDraft()"
              >
                {{ t().liNewRecordSend }}
              </button>
            </div>
          }
          <p class="note" role="status" aria-live="polite" data-testid="li-new-record-state">{{ prWaits() || draftState() }}</p>
        </div>
      }
    </div>
  `,
  styles: `
    :host {
      display: block;
      min-width: 0;
    }
    /* A phone or touch screen reads 16 px in every field, so iOS does not zoom in. */
    @media (max-width: 850px), (pointer: coarse) {
      :host {
        --bx-font-size-md: var(--control-font);
      }
    }
    /* One line on a wide window: the box takes the free width, the chips and the status follow; on the
       phone they wrap. */
    /* A row gap wider than the focus ring, so the focused box never meets the chips wrapped under it. */
    .search {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: calc(var(--bx-focus-width) + var(--bx-focus-offset) + 2px) var(--bx-space-2);
      min-width: 0;
    }
    bx-search-popover {
      flex: 3 1 16rem;
      min-width: 0;
    }
    /* The global input rule puts 9 px above every field; on this line the field sits level. */
    bx-search-popover ::ng-deep input {
      margin-top: 0;
    }
    .new-record {
      flex-basis: 100%;
    }
    label,
    .meta {
      font-size: 0.8rem;
      color: var(--muted);
    }
    label {
      margin: 0;
    }
    /* One line that keeps its height whether it says anything or not, so the views below never move. */
    .meta {
      flex: 1 1 10rem;
      min-width: 0;
      min-height: 1.4em;
      overflow: hidden;
      white-space: nowrap;
      text-overflow: ellipsis;
    }
    .warn {
      color: var(--warn);
    }
    .chips {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 4px;
      font-size: 0.75rem;
    }
    .chip {
      padding: 1px 8px;
      border: 1px solid var(--border);
      border-radius: 999px;
      background: var(--bg);
      color: var(--muted);
    }
    .chip[aria-pressed='true'] {
      border-color: var(--accent);
      color: var(--text);
      background: var(--panel2);
    }
    .new-record,
    .new-form {
      display: grid;
      gap: 4px;
      justify-items: start;
      min-width: 0;
    }
    .new-form {
      grid-template-columns: minmax(0, 1fr);
      justify-items: stretch;
      max-width: 480px;
      width: 100%;
    }
    .new-form .chip {
      justify-self: start;
    }
    .note {
      margin: 0;
      font-size: 0.8rem;
      color: var(--muted);
      overflow-wrap: anywhere;
    }
  `,
})
export class LiveIndexSearch {
  /** F-169-T05: what was found, for the card's views; null when the box asks nothing. */
  readonly found = output<SearchFound | null>();
  /** F-169-T07: the projects a new record can go to, from the graph the card read. */
  readonly repos = input<readonly RepoName[]>([]);
  readonly shownCount = input<number | null>(null);
  /** F-169-T14: the projects the Workshop leaves out; the popover's project toggles and the views share it. */
  readonly reposOff = model<readonly string[]>([]);
  /** F-169-T14: a result picked in the popover, for the card to open on its page. */
  readonly opened = output<SearchHit>();

  protected readonly t = inject(Language).t;
  private readonly session = inject(Session);
  private readonly indexStatus = inject(WorkshopStatus);
  /** F-196-T02: a new record waits for a fresh index (it opens a PR), saying so; never queued. */
  protected readonly prWaits = computed(() => (this.indexStatus.stale() ? this.t().liStaleWaits : ''));
  protected readonly query = signal('');
  protected readonly busy = signal(false);
  protected readonly view = signal<LiveIndexSearchView | null>(null);
  protected readonly kinds = SEARCH_KINDS;
  protected readonly kindOn = signal<string[]>([...SEARCH_KINDS]);
  protected readonly fieldOn = signal<string[]>([...SEARCH_FIELDS]);
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor() {
    inject(DestroyRef).onDestroy(() => clearTimeout(this.timer));
  }

  /** F-169-T07: a search that found nothing offers its words as a new record, in the project the owner picks. */
  protected readonly offer = computed(() => {
    const v = this.view();
    return !this.busy() && v?.state === 'ready' && !v.hits.length && !v.skipped.length;
  });
  /** B-307: nothing found says so only when every project was read; else it names the projects the index skipped. */
  protected readonly noneWords = computed(() => {
    const v = this.view();
    const t = this.t();
    return v?.state === 'ready' && v.skipped.length ? `${t.liSearchSkipped} ${v.skipped.join(', ')}` : t.liSearchNone;
  });
  protected readonly drafting = signal(false);
  protected readonly draftRepo = signal('');
  protected readonly draftTitle = signal('');
  protected readonly draftState = signal('');
  protected readonly repoOptions = computed(() => [
    { value: '', label: this.t().liNewRecordPick },
    ...this.repos().map((r) => ({ value: r.id, label: r.label })),
  ]);

  protected startDraft(): void {
    this.draftTitle.set(this.query().trim());
    this.drafting.set(true);
  }

  /** Checks the project against its origin, then asks for the owner's Orange card; nothing is written before it. */
  protected async sendDraft(): Promise<void> {
    if (this.prWaits()) return;
    const t = this.t();
    const request = { repo: this.draftRepo(), title: this.draftTitle() };
    this.draftState.set(t.liNewRecordSending);
    try {
      const proposal = (await this.session.request('live-index/records/propose', {
        method: 'POST',
        body: JSON.stringify(request),
      })) as { ok: true; title: string } | { ok: false; message: string };
      if (!proposal.ok) return void this.draftState.set(`${t.liNewRecordFailed} ${proposal.message}`);
      const act = (await this.session.request('actions', {
        method: 'POST',
        body: JSON.stringify({
          request: proposal.title,
          tool: 'solution.new_record_pr',
          args: request,
          stage: 'production',
        }),
      })) as { outcome: string; reason?: string };
      this.draftState.set(
        act.outcome === 'approval'
          ? t.liNewRecordWaiting
          : act.outcome === 'grant'
            ? t.liNewRecordSent
            : `${t.liNewRecordFailed} ${act.reason ?? ''}`,
      );
    } catch (e) {
      this.draftState.set(`${t.liNewRecordFailed} ${e instanceof Error ? e.message : ''}`);
    }
  }

  /** F-169-T14: the popover's rows, one per kind, in the chips' order. */
  protected readonly popKinds = computed(() => {
    const t = this.t();
    return [
      { id: 'record', label: t.liSearchRecords },
      { id: 'step', label: t.liSearchSteps },
      { id: 'area', label: t.liSearchAreas },
      { id: 'idea', label: t.liSearchIdeas },
    ];
  });
  protected readonly popFields = computed(() => SEARCH_FIELDS.map((f) => ({ id: f, label: this.fieldLabel(f) })));
  protected readonly popProjects = computed(() =>
    this.repos().map((r) => ({ id: r.id, label: r.label, ...(r.emoji ? { icon: r.emoji } : {}) })),
  );
  protected readonly projectsOn = computed(() =>
    this.repos()
      .map((r) => r.id)
      .filter((id) => !this.reposOff().includes(id)),
  );
  /** What the index found in the projects left on, with the project's icon before the ID. */
  private readonly shownHits = computed(() => {
    const v = this.view();
    const off = this.reposOff();
    return v?.state === 'ready' ? v.hits.filter((h) => !off.includes(h.ref.split(':')[0]!)) : [];
  });
  protected readonly results = computed(() =>
    this.shownHits().map((h) => {
      const r = this.repos().find((x) => x.id === h.ref.split(':')[0]);
      return {
        kind: h.kind,
        id: h.ref,
        title: h.title,
        ...(r?.emoji ? { icon: r.emoji } : {}),
        ...(h.kind === 'step' ? { item: stepItem(h, this.repos(), this.t()) } : {}),
        ...(h.snippet !== h.title ? { detail: h.snippet } : {}),
      };
    }),
  );

  protected openResult(ref: SearchResultRef): void {
    const hit = this.shownHits().find((h) => h.kind === ref.kind && h.ref === ref.id);
    if (hit) this.opened.emit(hit);
  }

  /** The last field stays on: turning it off sends the same list back, so the toggle shows pressed again. */
  protected setFields(on: readonly string[]): void {
    this.fieldOn.set(on.length ? [...on] : [...this.fieldOn()]);
    if (on.length) this.onQuery(this.query());
  }

  protected setProjects(on: readonly string[]): void {
    this.reposOff.set(
      this.repos()
        .map((r) => r.id)
        .filter((id) => !on.includes(id)),
    );
  }

  protected kindLabel(k: string): string {
    const t = this.t();
    return { records: t.liSearchRecords, steps: t.liSearchSteps, areas: t.liSearchAreas }[k] ?? t.liSearchIdeas;
  }

  protected fieldLabel(f: string): string {
    const t = this.t();
    return f === 'id' ? t.liSearchFieldId : f === 'title' ? t.liSearchFieldTitle : t.liSearchFieldText;
  }

  /** A chip turns its kind or field on or off; the last one of a group stays on. */
  protected toggle(group: typeof this.kindOn, name: string): void {
    group.update((on) => (on.includes(name) ? on.filter((x) => x !== name) : [...on, name]));
    this.onQuery(this.query());
  }

  protected onQuery(value: string): void {
    this.query.set(value);
    this.drafting.set(false);
    this.draftState.set('');
    clearTimeout(this.timer);
    const q = value.trim();
    if (q.length < 2) {
      this.view.set(null);
      this.busy.set(false);
      this.found.emit(null);
      return;
    }
    this.busy.set(true);
    this.timer = setTimeout(() => void this.search(q), TYPE_PAUSE_MS);
  }

  private async search(q: string): Promise<void> {
    let answer: LiveIndexSearchView;
    try {
      const params = new URLSearchParams({ q });
      if (this.kindOn().length < SEARCH_KINDS.length)
        params.set('kinds', SEARCH_KINDS.filter((k) => this.kindOn().includes(k)).join(','));
      if (this.fieldOn().length < SEARCH_FIELDS.length)
        params.set('fields', SEARCH_FIELDS.filter((f) => this.fieldOn().includes(f)).join(','));
      answer = (await this.session.request(`live-index/search?${params.toString()}`)) as LiveIndexSearchView;
    } catch (e) {
      answer = { state: 'missing', reason: e instanceof Error ? e.message : '' };
    }
    if (this.query().trim() !== q) return; // a newer query is on its way
    this.view.set(answer);
    this.busy.set(false);
    this.found.emit(answer.state === 'ready' ? { query: q, hits: answer.hits } : null);
  }
}

/**
 * F-169-T05: what the search found that the loaded graph has no card for, listed under the views with what it is:
 * project icon, ID, kind, title and snippet with the query's words marked, area, hours and state in words.
 */
@Component({
  selector: 'nerv-live-index-search-outside',
  imports: [BxDialog, BxStepCard],
  template: `
    @if (hits().length) {
      <section class="outside" data-testid="li-search-outside" aria-labelledby="li-search-outside-h">
        <h3 id="li-search-outside-h">{{ t().liSearchOutside }}</h3>
        <ul>
          @for (h of hits(); track h.ref) {
            <li data-testid="li-search-hit" [class.step]="h.kind === 'step'">
              @if (h.kind === 'step') {
                <bx-step-card size="row" plain [item]="stepItem(h, repos(), t())" [mark]="idQuery() ? '' : query().trim()" />
              } @else {
              @let r = repoMark(repos(), h.ref.split(':')[0]);
              <span class="head">
                <span class="project">
                  @if (r.mark !== r.name) {
                    <span aria-hidden="true">{{ r.mark }}</span>
                  }
                  {{ r.name }}</span
                >
                <span class="ref">{{ h.ref }}</span>
                <span>{{ kindWord(h) }}</span>
              </span>
              <span class="title">
                @for (p of marks(h.title); track $index) {
                  @if (p.mark) {
                    <mark>{{ p.text }}</mark>
                  } @else {
                    {{ p.text }}
                  }
                }
              </span>
              }
              @if (h.snippet !== h.title) {
                <span class="snippet">
                  @for (p of marks(h.snippet); track $index) {
                    @if (p.mark) {
                      <mark>{{ p.text }}</mark>
                    } @else {
                      {{ p.text }}
                    }
                  }
                </span>
              }
              @if (h.kind === 'idea') {
                @if (h.records?.length) {
                  <span class="facts">{{ t().liSearchNames }}: {{ h.records.join(', ') }}</span>
                }
                <button type="button" class="open-idea" data-testid="li-search-open-idea" (click)="openIdea(h, $event)">
                  {{ t().liSearchOpenIdea }}
                </button>
              }
              <span class="facts">
                @if (h.kind === 'step') {
                  <span>{{ kindWord(h) }}</span>
                }
                @if (h.area && h.kind !== 'area') {
                  <span>{{ areaTitle(h) }}</span>
                }
                @if (h.remainingHours != null && h.kind !== 'step') {
                  <span>{{ h.remainingHours }} h</span>
                }
                @if (h.state && h.kind !== 'step') {
                  <span class="state" [attr.data-state]="h.state">{{ stateWord(h.state) }}</span>
                }
              </span>
            </li>
          }
        </ul>
      </section>
    }
    <!-- An idea opens here, read from its project's checkout. -->
    <bx-dialog [open]="!!idea()" [heading]="idea()?.title ?? ''" (closed)="idea.set(null)">
      @if (idea(); as d) {
        <section class="doc" data-testid="li-search-idea" [attr.aria-label]="d.title">
          @if (d.html) {
            <div class="doc-body" [innerHTML]="d.html"></div>
          } @else {
            <p class="note" role="status">{{ d.note }}</p>
          }
        </section>
      }
      <button bx-dialog-actions type="button" class="open-idea" data-testid="li-search-idea-close" (click)="idea.set(null)">
        {{ t().smCloseResult }}
      </button>
    </bx-dialog>
  `,
  styles: `
    :host {
      display: block;
      min-width: 0;
    }
    h3 {
      margin: 8px 0 4px;
      font-size: 0.85rem;
    }
    ul {
      list-style: none;
      margin: 0;
      padding: 0;
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(min(100%, 240px), 1fr));
      gap: 4px;
    }
    .open-idea {
      justify-self: start;
      font: inherit;
      font-size: 0.8rem;
      color: var(--accent);
      background: none;
      border: 1px solid var(--border);
      border-radius: 4px;
      padding: 0 6px;
      min-height: 24px;
      cursor: pointer;
    }
    /* An idea reads in a large dialog over the page, as a Summary result does; it scrolls inside. */
    bx-dialog {
      --bx-dialog-width: 1200px;
    }
    .doc-body {
      max-height: 70vh;
      overflow: auto;
      color: var(--text);
      font-size: 0.9rem;
    }
    li {
      display: grid;
      gap: 2px;
      padding: 4px 6px;
      border: 1px solid var(--border);
      border-left: 3px solid var(--accent);
      border-radius: 4px;
      background: var(--panel2);
      color: var(--text);
      font-size: 0.85rem;
      overflow-wrap: anywhere;
      min-width: 0;
    }
    /* A step's own card draws its frame. */
    li.step {
      padding: 0;
      border: 0;
      background: none;
    }
    .head,
    .facts {
      display: flex;
      flex-wrap: wrap;
      gap: 2px 8px;
      font-size: 0.75rem;
      color: var(--muted);
    }
    .ref,
    .title {
      font-weight: 600;
      color: var(--text);
    }
    .snippet {
      color: var(--muted);
    }
    mark {
      background: none;
      color: inherit;
      font-weight: 700;
      text-decoration: underline;
      text-decoration-color: var(--accent);
      text-decoration-thickness: 2px;
    }
    .state[data-state='blocked'] {
      color: var(--warn);
    }
  `,
})
export class LiveIndexSearchOutside {
  readonly hits = input<readonly SearchHit[]>([]);
  readonly query = input('');
  /** The projects' icons and names, and the areas' titles, from the graph the card read. */
  readonly repos = input<readonly RepoName[]>([]);
  readonly shownCount = input<number | null>(null);
  readonly areas = input<readonly WorkshopArea[]>([]);

  protected readonly t = inject(Language).t;
  protected readonly repoMark = repoMark;
  protected readonly stepItem = stepItem;
  protected readonly idQuery = computed(() => isIdQuery(this.query()));
  private readonly session = inject(Session);
  /** F-169-T11: the idea open in the dialog, its rendered file or why it is not there. */
  protected readonly idea = signal<{ ref: string; title: string; html: string; note: string } | null>(null);

  /** Opens an idea in the dialog; F-169-T14: the search popover opens one here too, with no click event. */
  async openIdea(h: SearchHit, event?: Event): Promise<void> {
    // The dialog returns focus to what had it when it opened; Safari does not focus a clicked button by itself.
    (event?.currentTarget as HTMLElement | undefined)?.focus();
    const [repo, path] = h.ref.split(':') as [string, string];
    const file = `docs/${path}`;
    const t = this.t();
    this.idea.set({ ref: h.ref, title: h.title, html: '', note: t.wgDocLoading });
    let shown: { html: string; note: string };
    try {
      const r = (await this.session.request(`live-index/doc?${new URLSearchParams({ repo, file }).toString()}`)) as
        { state: 'ready'; html: string } | { state: 'missing'; reason: string };
      shown =
        r.state === 'ready'
          ? { html: underDialog(r.html), note: '' }
          : { html: '', note: `${t.wgDocMissing} ${r.reason}` };
    } catch (e) {
      shown = { html: '', note: `${t.wgDocMissing} ${e instanceof Error ? e.message : ''}` };
    }
    if (this.idea()?.ref === h.ref) this.idea.set({ ref: h.ref, title: h.title, ...shown });
  }

  protected marks(text: string): { text: string; mark: boolean }[] {
    return this.idQuery() ? [{ text, mark: false }] : searchMarks(text, this.query());
  }

  protected kindWord(h: SearchHit): string {
    const t = this.t();
    return { step: t.liSearchStep, area: t.liSearchArea, idea: t.liSearchIdea, record: t.liSearchRecord }[h.kind];
  }

  protected areaTitle(h: SearchHit): string {
    const repo = h.ref.split(':')[0];
    return this.areas().find((a) => a.repo === repo && a.id === h.area)?.title ?? h.area ?? '';
  }

  protected stateWord(state: NonNullable<SearchHit['state']>): string {
    return stepStateWord(state, stepStateWords(this.t()));
  }
}
