import { DOCUMENT, NgTemplateOutlet } from '@angular/common';
import {
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  input,
  model,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import {
  BxAlert,
  BxBadge,
  BxButton,
  BxCheckbox,
  BxCombobox,
  BxFormField,
  BxInput,
  BxSelect,
  BxTabs,
} from '@voidbrain/bricks/components';
import {
  MAX_BRANCH,
  MAX_MESSAGE,
  whyNot,
  type GitAction,
  type GitFile,
  type GitPlace,
  type GitStatus,
  type GitWhy,
} from '../../src/git-view.ts';
import { folderOptions } from './folder-options.ts';
import { GitHistoryView } from './git-history.ts';
import { GIT_HISTORY_WORDS } from './git-history-words.ts';
import { Language } from './language.ts';
import { RequestError, Session } from './session.ts';
import { TerminalOpener } from './terminal-opener.ts';

/** The window's folder while the owner has not picked a project. */
export const NO_PROJECT = 'git';

/** Several Git windows can be open. */
let windows = 0;

/** What went wrong, in words, with what git said and whether a terminal can help. */
interface Trouble {
  words: string;
  detail?: string | undefined;
}

/**
 * F-174-T16: the Git window. A picker names a project's checkout or worktree; then its branch, what is to push and to
 * pull, the changed files with a tick for each, and the commit. The base decides what is allowed (src/git-panel.ts) by
 * the same `whyNot` that closes a button here, and says no when something changed since the list was read.
 */
@Component({
  selector: 'nerv-git-window',
  imports: [
    BxAlert,
    BxBadge,
    BxButton,
    BxCheckbox,
    BxCombobox,
    BxFormField,
    BxInput,
    BxSelect,
    BxTabs,
    GitHistoryView,
    NgTemplateOutlet,
  ],
  template: `
    <div class="bar">
      <bx-combobox
        class="place"
        data-testid="git-place"
        [ariaLabel]="t().gitPlace"
        [listboxLabel]="t().gitPlace"
        [placeholder]="t().gitPick"
        [emptyText]="t().foEmpty"
        [sortable]="false"
        [options]="placeOptions()"
        [value]="place() === none ? '' : place()"
        [disabled]="!!doing()"
        (valueChange)="pick($event)"
      />
      <bx-button size="sm" variant="ghost" data-testid="git-refresh" [disabled]="!!doing() || place() === none" (pressed)="again()">{{ t().gitRefresh }}</bx-button>
    </div>
    @if (place() !== none) {
      <bx-tabs #views [tablistOnly]="true" [label]="w().view" [tabs]="viewTabs()" [selected]="view()" (selectedChange)="view.set($event)" />
    }
    <p class="meta" role="status" data-testid="git-said">{{ said() }}</p>
    @if (trouble(); as wrong) {
      <bx-alert tone="warn" announce="polite" data-testid="git-trouble">
        <p>{{ wrong.words }}</p>
        @if (wrong.detail) {
          <p class="meta">{{ t().gitDetail }}</p>
          <pre data-testid="git-detail">{{ wrong.detail }}</pre>
        }
        @if (canOpen()) {
          <bx-button size="sm" data-testid="git-terminal" (pressed)="terminal()">{{ t().gitTerminal }}</bx-button>
        }
      </bx-alert>
    }
    <div [id]="panel" [attr.role]="place() === none ? null : 'tabpanel'" [attr.aria-labelledby]="tabs()?.tabId(view()) ?? null">
    @if (history(); as kind) {
      <nerv-git-history [place]="place()" [primary]="kind === 'primary'" [branch]="status()?.branch ?? null" [fresh]="fresh()" />
    } @else if (status(); as s) {
      <div class="body">
        <p class="branch">
          <span class="meta">{{ t().gitBranch }}</span>
          <strong data-testid="git-branch">{{ s.branch ?? t().gitNoBranch }}</strong>
          <span class="meta" data-testid="git-counts">{{ counts(s) }}</span>
        </p>
        <div class="bar">
          <bx-button size="sm" data-testid="git-fetch" [disabled]="shut('fetch')" (pressed)="act('fetch')">{{ t().gitFetch }}</bx-button>
          <bx-button size="sm" data-testid="git-pull" [disabled]="shut('pull')" (pressed)="act('pull')">{{ t().gitPull }}</bx-button>
          <bx-button size="sm" data-testid="git-push" [disabled]="shut('push')" (pressed)="act('push', { head: s.head })">{{ t().gitPush }}</bx-button>
        </div>
        @if (closed(); as why) {
          <p class="meta" data-testid="git-why">{{ why }}</p>
        }
        @if (s.branches.length && !shut('switch', true)) {
          <div class="bar">
            <bx-select data-testid="git-branches" [ariaLabel]="t().gitOther" [options]="branchOptions()" [value]="target()" [disabled]="!!doing()" (valueChange)="target.set($event)" />
            <bx-button size="sm" data-testid="git-switch" [disabled]="shut('switch') || !target()" (pressed)="act('switch', { branch: target() })">{{ t().gitSwitch }}</bx-button>
          </div>
        }
        <div class="bar">
          @if (!shut('branch', true)) {
            <bx-button size="sm" data-testid="git-new-branch" controls="git-new" [expanded]="making() === 'branch'" [disabled]="!!doing()" (pressed)="make('branch')">{{ t().gitNewBranch }}</bx-button>
          }
          <bx-button size="sm" data-testid="git-new-worktree" controls="git-new" [expanded]="making() === 'worktree'" [disabled]="!!doing()" (pressed)="make('worktree')">{{ t().gitNewWorktree }}</bx-button>
        </div>
        <form id="git-new" [hidden]="!making()" (submit)="$event.preventDefault(); create()">
          @if (making(); as what) {
            <bx-form-field [label]="t().gitName" [hint]="(what === 'branch' ? t().gitBranchHint : t().gitWorktreeHint).replace('{main}', s.main)">
              <bx-input data-testid="git-name" [(value)]="name" />
            </bx-form-field>
            <div class="bar">
              <bx-button size="sm" type="submit" data-testid="git-create" [disabled]="!!doing() || !name().trim() || name().trim().length > maxName">{{ t().gitCreate }}</bx-button>
              <bx-button size="sm" variant="ghost" (pressed)="making.set(null)">{{ t().jfCancel }}</bx-button>
            </div>
          }
        </form>
        <h3 id="git-files">{{ t().gitFiles.replace('{n}', '' + s.total) }}</h3>
        @if (s.total > s.files.length) {
          <p class="meta">{{ t().gitMore.replace('{n}', '' + s.files.length) }}</p>
        }
        @if (s.files.length) {
          <ul aria-labelledby="git-files" data-testid="git-list">
            @for (f of s.files; track $index) {
              <li>
                <ng-template #file>
                  <span class="name">{{ f.name }}</span>
                  <span class="meta">{{ kind(f) }}</span>
                  @if (f.keys) {
                    <bx-badge tone="warn" appearance="outline">{{ t().gitKeys }}</bx-badge>
                  }
                </ng-template>
                @if (canCommit()) {
                  <bx-checkbox
                    size="sm"
                    [checked]="ticked().has($index)"
                    [disabled]="!!f.kept || !!doing()"
                    (checkedChange)="tick($index, $event)"
                    ><span class="file"><ng-container [ngTemplateOutlet]="file" /></span
                  ></bx-checkbox>
                } @else {
                  <span class="file"><ng-container [ngTemplateOutlet]="file" /></span>
                }
              </li>
            }
          </ul>
        } @else {
          <p class="meta" data-testid="git-clean">{{ t().gitClean }}</p>
        }
        @if (canCommit()) {
          <div class="bar">
            <bx-button size="sm" variant="ghost" data-testid="git-all" [disabled]="!!doing()" (pressed)="all()">{{ t().gitAll }}</bx-button>
          </div>
          <form (submit)="$event.preventDefault(); commit(s)">
            <bx-form-field [label]="t().gitMessage">
              <bx-input data-testid="git-message" [(value)]="message" />
            </bx-form-field>
            <div class="bar">
              <bx-button size="sm" variant="primary" type="submit" data-testid="git-commit" [disabled]="!!doing() || !ticked().size || !message().trim() || message().length > maxMessage">{{ commitWord() }}</bx-button>
            </div>
          </form>
        }
      </div>
    }
    </div>
  `,
  styles: `
    :host {
      display: block;
      height: 100%;
      overflow: auto;
      font-size: var(--bx-font-size-sm);
      background: var(--panel);
      --bx-form-field-gap: 4px;
    }
    .bar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
    }
    :host > .bar,
    :host > p,
    :host > bx-tabs,
    :host > bx-alert {
      margin: 8px;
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
    .body,
    form {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: 8px;
    }
    .body {
      padding: 0 8px 8px;
    }
    form[hidden] {
      display: none;
    }
    p,
    h3 {
      margin: 0;
      font-size: inherit;
    }
    .meta {
      color: var(--muted);
    }
    .branch {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
    }
    strong,
    .name {
      min-width: 0;
      overflow-wrap: anywhere;
    }
    ul {
      margin: 0;
      padding: 0;
      list-style: none;
    }
    li {
      padding: 4px 0;
    }
    li ::ng-deep label {
      margin: 0;
    }
    .file {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
    }
    .name {
      flex: 0 1 auto;
    }
    pre {
      margin: 0 0 8px;
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }
    form ::ng-deep .bx-form-field-label {
      margin: 0;
    }
  `,
})
export class GitWindow {
  private readonly session = inject(Session);
  private readonly opener = inject(TerminalOpener);
  protected readonly t = inject(Language).t;
  readonly place = input.required<string>();
  /** The place the owner picked, or the worktree that was just made. */
  readonly open = output<string>();
  /** A worktree was made, so there is one more folder. */
  readonly made = output<void>();
  /** The page keeps it: Bricks draws the window anew between a wide and a narrow page. */
  readonly message = model('');

  protected readonly none = NO_PROJECT;
  private readonly lang = inject(Language).lang;
  protected readonly w = computed(() => GIT_HISTORY_WORDS[this.lang()]);
  /** F-174-T08: the folder's changes, or the project's commits. */
  protected readonly view = signal('changes');
  protected readonly fresh = signal(0);
  protected readonly panel = `git-view-${++windows}`;
  protected readonly tabs = viewChild<BxTabs>('views');
  protected readonly viewTabs = computed(() =>
    (['changes', 'history'] as const).map((id) => ({ id, label: this.w()[id], controls: this.panel })),
  );
  /** The kind of the folder whose commits are shown; null while its changes are, or before the folders are read. */
  protected readonly history = computed(() =>
    this.view() === 'history' ? (this.places().find((p) => p.id === this.place())?.kind ?? null) : null,
  );
  protected readonly maxMessage = MAX_MESSAGE;
  protected readonly maxName = MAX_BRANCH;
  private readonly places = signal<GitPlace[]>([]);
  protected readonly status = signal<GitStatus | null>(null);
  protected readonly said = signal('');
  protected readonly trouble = signal<Trouble | null>(null);
  protected readonly doing = signal<GitAction | null>(null);
  /** The files chosen, by their place in the list. */
  protected readonly ticked = signal<ReadonlySet<number>>(new Set());
  protected readonly target = signal('');
  protected readonly making = signal<'branch' | 'worktree' | null>(null);
  protected readonly name = signal('');
  /** Only the last reading asked for counts. */
  private reading = 0;

  protected readonly placeOptions = computed(() => {
    const jobs = new Set(this.places().flatMap((p) => (p.kind === 'job' ? [p.id] : [])));
    return folderOptions(this.places(), this.opener, this.t(), this.place(), (id) =>
      jobs.has(id) ? this.t().gitJob : '',
    );
  });
  protected readonly branchOptions = computed(() => [
    { value: '', label: this.t().gitOther },
    ...(this.status()?.branches ?? []).map((b) => ({ value: b, label: b })),
  ]);
  protected readonly canOpen = computed(() => this.opener.folders().has(this.place()));
  protected readonly canCommit = computed(() => {
    const s = this.status();
    return !!s && whyNot('commit', s) === null;
  });
  /** Why most of it is closed here, or why the branch can neither be pushed nor pulled. */
  protected readonly closed = computed(() => {
    const s = this.status();
    const why = s && [whyNot('switch', s), whyNot('push', s)].find((w) => w && w !== 'nothing');
    return why ? this.words(why) : '';
  });
  protected readonly commitWord = computed(() => {
    const n = this.ticked().size;
    return (n === 1 ? this.t().gitCommitOne : this.t().gitCommit).replace('{n}', String(n));
  });

  constructor() {
    void this.list();
    effect(() => {
      const place = this.place();
      untracked(() => {
        this.status.set(null);
        this.ticked.set(new Set());
        this.making.set(null);
        this.trouble.set(null);
        if (place !== NO_PROJECT) void this.read(this.said());
      });
    });
    // An agent or a terminal may have worked here meanwhile.
    const page = inject(DOCUMENT);
    const back = () => {
      if (page.visibilityState === 'visible' && this.status() && !this.doing()) void this.read(this.said());
    };
    page.addEventListener('visibilitychange', back);
    inject(DestroyRef).onDestroy(() => {
      this.reading++;
      page.removeEventListener('visibilitychange', back);
    });
  }

  protected pick(place: string): void {
    this.said.set('');
    this.open.emit(place);
  }

  private async list(): Promise<void> {
    try {
      this.places.set(((await this.session.request('git')) as { places: GitPlace[] }).places);
    } catch (e) {
      this.fail(e);
    }
  }

  protected again(): void {
    this.fresh.update((n) => n + 1);
    void this.read();
  }

  protected async read(said = ''): Promise<void> {
    const place = this.place();
    const mine = ++this.reading;
    this.said.set(said || this.t().gitReading);
    try {
      const got = await this.post('status', { place });
      if (mine !== this.reading) return;
      this.show(got as GitStatus);
      this.trouble.set(null);
      this.said.set(said);
    } catch (e) {
      if (mine !== this.reading) return;
      this.said.set('');
      this.fail(e);
    }
  }

  /** Shows a state; what was chosen stays chosen where the same file is still in the list. */
  private show(s: GitStatus): void {
    const before = this.status();
    if (before?.list !== s.list) {
      const names = [...this.ticked()].map((n) => before!.files[n]!.name);
      const only = (files: readonly GitFile[], name: string) => files.filter((f) => f.name === name).length === 1;
      this.ticked.set(
        new Set(
          names.flatMap((name) =>
            only(before!.files, name) && only(s.files, name) ? s.files.findIndex((f) => f.name === name) : [],
          ),
        ),
      );
    }
    this.status.set(s);
    if (!s.branches.includes(this.target())) this.target.set('');
  }

  /** `always`: closed for good in this state, not only while something runs. */
  protected shut(action: GitAction, always = false): boolean {
    const s = this.status();
    return !s || whyNot(action, s) !== null || (!always && !!this.doing());
  }

  protected async act(action: GitAction, asked: object = {}): Promise<boolean> {
    if (this.doing()) return false;
    const place = this.place();
    this.reading++;
    this.doing.set(action);
    this.trouble.set(null);
    this.said.set(this.t().gitWorking);
    try {
      const got = await this.post(action, { place, ...asked });
      this.said.set(this.done(action));
      if (action === 'worktree') {
        this.made.emit();
        await this.list();
        this.open.emit((got as { place: string }).place);
      } else this.show(got as GitStatus);
      return true;
    } catch (e) {
      this.said.set('');
      // What it did before it stopped shows too, a fetch say.
      const now = await this.post('status', { place }).catch(() => null);
      if (now) this.show(now as GitStatus);
      this.fail(e);
      return false;
    } finally {
      this.doing.set(null);
    }
  }

  protected async commit(s: GitStatus): Promise<void> {
    const files = [...this.ticked()].sort((a, b) => a - b);
    if (!files.length || !this.message().trim()) return;
    if (!(await this.act('commit', { list: s.list, files, message: this.message() }))) return;
    this.message.set('');
    this.ticked.set(new Set());
  }

  protected make(what: 'branch' | 'worktree'): void {
    this.name.set('');
    this.making.update((now) => (now === what ? null : what));
  }
  protected async create(): Promise<void> {
    const what = this.making();
    if (what && this.name().trim() && (await this.act(what, { name: this.name().trim() }))) this.making.set(null);
  }

  protected tick(n: number, on: boolean): void {
    this.ticked.update((now) => new Set(on ? [...now, n] : [...now].filter((x) => x !== n)));
  }
  /** All but those that can hold a key: these are chosen one by one. */
  protected all(): void {
    const files = this.status()?.files ?? [];
    this.ticked.set(new Set(files.flatMap((f, n) => (f.kept || f.keys ? [] : n))));
  }

  protected terminal(): void {
    this.opener.asked.set(this.place());
  }

  protected counts(s: GitStatus): string {
    const t = this.t();
    if (s.remote)
      return t.gitCounts.replace('{push}', String(s.remote.ahead)).replace('{pull}', String(s.remote.behind));
    if (!s.branch) return '';
    return s.beyondMain === null
      ? t.gitNew
      : t.gitNewCounts.replace('{n}', String(s.beyondMain)).replace('{main}', s.main);
  }
  protected kind(f: GitFile): string {
    const t = this.t();
    if (f.kept) return { filter: t.gitKeptFilter, repository: t.gitKeptRepository, name: t.gitKeptName }[f.kept];
    return { new: t.gitAdded, changed: t.gitChanged, deleted: t.gitDeleted, conflict: t.gitConflict }[f.change];
  }
  private done(action: GitAction): string {
    const t = this.t();
    return {
      fetch: t.gitFetched,
      pull: t.gitPulled,
      push: t.gitPushed,
      commit: t.gitCommitted,
      switch: t.gitSwitched,
      branch: t.gitBranchMade,
      worktree: t.gitWorktreeMade,
    }[action];
  }

  private post(what: string, body: object): Promise<unknown> {
    return this.session.request(`git/${what}`, { method: 'POST', body: JSON.stringify(body) });
  }
  private fail(e: unknown): void {
    if (!(e instanceof RequestError)) throw e;
    this.trouble.set({ words: e.status ? this.words(e.code ?? '', e.message) : this.t().tmOffline, detail: e.detail });
  }
  private words(code: GitWhy | (string & {}), other = ''): string {
    const t = this.t();
    const known: Record<string, string> = {
      off: t.tmSignIn,
      rules: t.gitRules,
      gone: t.gitGone,
      busy: t.gitBusy,
      stale: t.gitStale,
      primary: t.gitWhyPrimary,
      job: t.gitWhyJob,
      underway: t.gitWhyUnderway,
      'no-branch': t.gitWhyNoBranch,
      main: t.gitWhyMain,
      nothing: t.gitWhyNothing,
      behind: t.gitWhyBehind,
      diverged: t.gitWhyDiverged,
      'no-remote': t.gitWhyNoRemote,
      'no-origin': t.gitNoOrigin,
      settings: t.gitSettings,
      address: t.gitAddress,
      filter: t.gitFilter,
      partial: t.gitPartial,
      submodules: t.gitSubmodules,
      name: t.gitBadName,
      exists: t.gitExists,
      message: t.gitNoMessage,
      identity: t.gitIdentity,
      overwrites: t.gitOverwrites,
      rejected: t.gitRejected,
      'sign-in': t.gitSignIn,
      offline: t.gitOffline,
      slow: t.gitSlow,
      large: t.gitLarge,
      failed: t.gitFailed,
    };
    return known[code] ?? other;
  }
}
