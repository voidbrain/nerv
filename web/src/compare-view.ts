import { NgTemplateOutlet } from '@angular/common';
import {
  Component,
  DestroyRef,
  ElementRef,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
} from '@angular/core';
import { BxButton, BxCombobox, BxIconButton, BxInput, BxSelect, BxSpinner } from '@voidbrain/bricks/components';
import { ofComparison, type SelectedLines } from '../../src/code-selected.ts';
import { commitSide, compareFailure, firstSides, sideOptions, sumNotes, textNote } from '../../src/compare-view.ts';
import { plainName, shownTexts, type ShownTexts } from '../../src/job-changes.ts';
import { projectName } from '../../src/running-agents.ts';
import type { CompareSides, CompareWay, FileComparison, VersionComparison } from '../../src/version-compare.ts';
import { ChangedFileLine } from './changed-file.ts';
import { CompareOpener } from './compare-opener.ts';
import { FileView } from './file-view.ts';
import { Language } from './language.ts';
import { readProjectIcon } from './project-icon.ts';
import { RequestError, Session } from './session.ts';

/** From this width, in px, a file is shown beside the list; below it opens under its row. */
const BESIDE = 720;
/** The project last compared on this device. */
const PROJECT_KEY = 'nerv.compare.project';

/**
 * F-174-T33 (picture: coding-selection-compare-1440.png): two versions of a project, each a branch, a commit or a
 * worktree, the files that differ and each one's text on both sides. Read-only. It follows the width it is given, so it
 * can stand in the page or in a window.
 */
@Component({
  selector: 'nerv-compare-view',
  imports: [
    BxButton,
    BxCombobox,
    BxIconButton,
    BxInput,
    BxSelect,
    BxSpinner,
    ChangedFileLine,
    FileView,
    NgTemplateOutlet,
  ],
  template: `
    <ng-template #opened>
      @if (note(); as words) {
        <p class="say" role="status" data-testid="vc-note">{{ words }}</p>
        @if (then(); as next) {
          <div class="bar last">
            <bx-button size="sm" variant="secondary" data-testid="vc-then" (pressed)="next === 'sides' ? readSides(false) : follow()">{{ next === 'sides' ? t().vcReload : t().vcCompareAgain }}</bx-button>
          </div>
        }
      } @else if (file(); as f) {
        @if (texts(); as s) {
          <nerv-file-view [viewId]="fixed() ? 'gh-code' : 'vc-code'" [file]="f" [texts]="s" [note]="textNote(f, s, lang())" [sends]="sends" />
        } @else {
          <p class="say" role="status">{{ t().jcReading }}</p>
        }
      }
    </ng-template>
    <section [attr.aria-labelledby]="fixed() ? null : 'vc-title'" [attr.aria-label]="fixed() ? t().vcFilesList : null">
      @if (!fixed()) {
      <header>
        <h2 id="vc-title" tabindex="-1">{{ t().vcTitle }}@if (project()) {<span> · </span>@if (icon()) {<span aria-hidden="true">{{ icon() }}</span>&ngsp;}{{ name(project()) }}}</h2>
        @if (!ownWindow()) {
          <div class="head-actions">
            @if (beside()) {
              <bx-icon-button icon="arrow" size="sm" data-testid="vc-own-window" [label]="t().owOpen + ' · ' + t().vcTitle" (pressed)="poppedOut.emit()" />
            }
            <bx-icon-button icon="close" size="sm" data-testid="vc-close" [label]="t().vcClose" (pressed)="closed.emit()" />
          </div>
        }
      </header>
      }
      @if (projects()?.length) {
        <div class="bar">
          @if (projects()!.length > 1) {
            <bx-select class="project" data-testid="vc-project" [ariaLabel]="t().vcProject" [options]="projectOptions()" [value]="project()" (valueChange)="choose($event)" />
          }
          @if (sides()) {
            <bx-combobox class="side" data-testid="vc-from" [ariaLabel]="t().vcFrom" [listboxLabel]="t().vcFrom" [placeholder]="t().vcFind" [emptyText]="t().vcEmpty" [options]="options()" [value]="asking() === 'from' ? 'commit' : from()" (valueChange)="pick('from', $event)" />
            <bx-button size="sm" variant="secondary" data-testid="vc-swap" (pressed)="swap()">{{ t().vcSwap }}</bx-button>
            <bx-combobox class="side" data-testid="vc-to" [ariaLabel]="t().vcTo" [listboxLabel]="t().vcTo" [placeholder]="t().vcFind" [emptyText]="t().vcEmpty" [options]="options()" [value]="asking() === 'to' ? 'commit' : to()" (valueChange)="pick('to', $event)" />
            <bx-select class="way" data-testid="vc-way" [ariaLabel]="t().vcWay" [options]="ways()" [value]="way()" (valueChange)="setWay($event)" />
          }
        </div>
        @if (asking(); as which) {
          <form class="bar" (submit)="$event.preventDefault(); useCommit()">
            <label for="vc-commit">{{ t().vcCommit }} · {{ which === 'from' ? t().vcFrom : t().vcTo }}</label>
            <bx-input inputId="vc-commit" data-testid="vc-commit" [(value)]="commit" />
            <bx-button size="sm" variant="secondary" type="submit" data-testid="vc-commit-use">{{ t().vcCommitUse }}</bx-button>
            <span class="also" role="status">{{ commitWrong() ? t().vcCommitWrong : '' }}</span>
          </form>
        }
      }
      <div class="sum" role="status" data-testid="vc-sum">
        @if (busy()) {
          <bx-spinner [label]="busy()" />
        } @else if (failure()) {
          <span>{{ failure() }}</span>
        } @else if (comparison(); as c) {
          @if (c.total) {
            <span>{{ c.total === 1 ? t().vcFile : t().vcFiles.replace('{n}', number(c.total)) }} · <span class="plus">+{{ number(c.added) }}</span>&ngsp;<span class="minus">−{{ number(c.removed) }}</span></span>
          } @else {
            <span>{{ t().vcNone }}</span>
          }
          @for (words of notes(); track words) {
            <span class="also">{{ words }}</span>
          }
        }
      </div>
      @if (failure() && !busy() && projects()?.length !== 0) {
        <div class="bar last">
          <bx-button size="sm" variant="secondary" data-testid="vc-again" (pressed)="again()">{{ t().vcAgain }}</bx-button>
          @if (sides()) {
            <bx-button size="sm" variant="secondary" data-testid="vc-reload" (pressed)="readSides(false)">{{ t().vcReload }}</bx-button>
          }
        </div>
      }
      @if (comparison()?.files?.length) {
        <div [class.beside]="beside()">
          <ul class="files" data-testid="vc-files" [attr.aria-label]="t().vcFilesList">
            @for (f of comparison()!.files; track $index) {
              @let on = place() === $index;
              <li>
                <nerv-changed-file [file]="f" [open]="on" [folds]="!beside()" (pressed)="toggle($index)" />
                @if (on && !beside()) {
                  <ng-container [ngTemplateOutlet]="opened" />
                }
              </li>
            }
          </ul>
          @if (beside()) {
            <div class="shown" data-testid="vc-shown">
              @if (place() === null) {
                <p class="say">{{ t().vcPick }}</p>
              } @else {
                <ng-container [ngTemplateOutlet]="opened" />
              }
            </div>
          }
        </div>
      }
    </section>
  `,
  styles: `
    :host {
      display: block;
      min-width: 0;
      container: compare / inline-size;
    }
    section {
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 8px;
      color: var(--text);
    }
    header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 8px 12px;
      border-bottom: 1px solid var(--border);
    }
    .head-actions {
      display: flex;
      align-items: center;
      gap: 4px;
    }
    h2 {
      margin: 0;
      font-size: 14px;
      font-weight: 600;
      letter-spacing: normal;
      text-transform: none;
      color: var(--text);
      overflow-wrap: anywhere;
    }
    h2:focus-visible {
      outline: 2px solid var(--accent);
      outline-offset: 4px;
      border-radius: 2px;
    }
    .bar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
      padding: 8px 12px 0;
      font-size: 13px;
    }
    .last {
      padding: 0 12px 12px;
    }
    .side {
      flex: 1 1 200px;
      min-width: 0;
    }
    /* The page's own rule for every input puts space above it. */
    .bar ::ng-deep input {
      margin-top: 0;
    }
    .way {
      max-width: 100%;
    }
    label {
      margin: 0;
      font-size: 13px;
      color: var(--muted);
    }
    .sum {
      display: grid;
      gap: 4px;
      padding: 8px 12px;
      font-size: 13px;
      color: var(--muted);
    }
    .plus,
    .minus {
      font-variant-numeric: tabular-nums;
    }
    .plus {
      color: var(--ok);
    }
    .minus {
      color: var(--danger);
    }
    .files {
      list-style: none;
      margin: 0;
      padding: 0;
      border-top: 1px solid var(--border);
    }
    .files li + li {
      border-top: 1px solid var(--border);
    }
    .beside {
      display: grid;
      grid-template-columns: minmax(200px, 28%) minmax(0, 1fr);
      border-top: 1px solid var(--border);
    }
    .beside .files {
      max-height: 560px;
      overflow: auto;
      border-top: 0;
      border-inline-end: 1px solid var(--border);
    }
    .say {
      margin: 0;
      padding: 12px;
      font-size: 13px;
      color: var(--muted);
    }
    @container compare (max-width: 719.98px) {
      .side,
      .way,
      .project {
        flex: 1 1 100%;
      }
    }
  `,
})
export class CompareView {
  readonly ownWindow = input(false);
  /** F-174-T08: only these two versions, without the title and the choices. */
  readonly fixed = input<{ repo: string; from: string; to: string } | null>(null);
  readonly poppedOut = output<void>();
  readonly closed = output<void>();

  private readonly session = inject(Session);
  private readonly language = inject(Language);
  protected readonly t = this.language.t;
  protected readonly lang = this.language.lang;
  protected readonly textNote = textNote;
  protected readonly name = projectName;

  protected readonly projects = signal<readonly string[] | null>(null);
  protected readonly project = signal('');
  protected readonly icon = signal('');
  protected readonly sides = signal<CompareSides | null>(null);
  protected readonly from = signal('');
  protected readonly to = signal('');
  protected readonly way = signal<CompareWay>('since-split');
  /** The side whose commit number is being typed. */
  protected readonly asking = signal<'from' | 'to' | null>(null);
  protected readonly commit = signal('');
  protected readonly commitWrong = signal(false);

  private readonly reading = signal<'' | 'sides' | 'versions'>('sides');
  /** What failed: the read of the projects or versions to choose from, or the comparison with its status. */
  private readonly failed = signal<'projects' | 'sides' | number | null>(null);
  protected readonly comparison = signal<VersionComparison | null>(null);
  /** The list was made again because a side changed. */
  private readonly moved = signal(false);
  protected readonly place = signal<number | null>(null);
  protected readonly note = signal('');
  /** What to do about the note: read the versions again, or compare them again. */
  protected readonly then = signal<'' | 'sides' | 'versions'>('');
  /** The open file that no longer differs after a comparison made again. */
  private readonly lost = signal('');
  protected readonly texts = signal<ShownTexts | null>(null);
  protected readonly beside = signal(false);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private running = false;
  /** The list whose side changed: the comparison on its way follows it. One follows by itself, then the owner asks. */
  private after = '';
  private followed = false;
  private gone = false;

  protected readonly file = computed(() => this.comparison()?.files[this.place() ?? -1]);
  protected readonly sends = (lines: SelectedLines) => ofComparison(lines, this.file()!, this.comparison()!);
  protected readonly busy = computed(() => {
    const t = this.t();
    return { '': '', sides: t.vcReadSides, versions: t.vcComparing }[this.reading()];
  });
  protected readonly failure = computed(() => {
    const [t, failed] = [this.t(), this.failed()];
    if (typeof failed === 'number') return compareFailure(failed, this.lang());
    if (failed) return t.vcSidesFailed;
    return this.projects()?.length === 0 ? t.vcNoProjects : '';
  });
  protected readonly notes = computed(() => {
    const [t, c, hidden] = [this.t(), this.comparison(), this.sides()?.hidden];
    return [
      ...(c ? sumNotes(c, this.way(), this.lang()) : []),
      ...(this.moved() ? [t.vcMoved] : []),
      ...(this.lost() ? [t.vcLost.replace('{file}', () => plainName(this.lost()))] : []),
      ...(hidden ? [t.vcHidden.replace('{n}', this.number(hidden))] : []),
    ];
  });
  protected readonly projectOptions = computed(() =>
    (this.projects() ?? []).map((id) => ({ value: id, label: projectName(id) })),
  );
  protected readonly options = computed(() => {
    const sides = this.sides();
    return sides ? sideOptions(sides, [this.from(), this.to()], this.comparison(), this.lang()) : [];
  });
  protected readonly ways = computed(() => [
    { value: 'since-split', label: this.t().vcSinceSplit },
    { value: 'everything', label: this.t().vcEverything },
  ]);

  constructor() {
    const host = this.host;
    const sized = new ResizeObserver(() => this.beside.set(host.clientWidth >= BESIDE));
    sized.observe(host);
    inject(DestroyRef).onDestroy(() => {
      this.gone = true;
      sized.disconnect();
    });
    effect(() => {
      const fixed = this.fixed();
      untracked(() => {
        if (!fixed) return void this.readProjects();
        this.project.set(fixed.repo);
        this.from.set(fixed.from);
        this.to.set(fixed.to);
        this.way.set('everything');
        this.compare();
      });
    });
  }

  protected number(n: number): string {
    return new Intl.NumberFormat(this.lang()).format(n);
  }

  private readonly opener = inject(CompareOpener);
  private async readProjects(): Promise<void> {
    this.failed.set(null);
    this.reading.set('sides');
    try {
      const { projects } = (await this.session.request('coding/compare/projects')) as { projects: string[] };
      this.projects.set(projects);
      const kept = localStorage.getItem(PROJECT_KEY);
      const start = this.opener.start();
      const here = projects.find((id) => start === id || start.startsWith(`${id}/`));
      if (here) return this.choose(here, start === here ? 'checkout' : `worktree:${start.slice(here.length + 1)}`);
      const first = projects.find((id) => id === kept) ?? projects[0];
      if (first) return this.choose(first);
    } catch {
      this.failed.set('projects');
    }
    this.reading.set('');
  }

  /** `to` is the version to begin with, when the project has it. */
  protected choose(project: string, to = ''): void {
    this.project.set(project);
    localStorage.setItem(PROJECT_KEY, project);
    this.sides.set(null);
    this.asking.set(null);
    this.icon.set('');
    void readProjectIcon(this.session, project).then((icon) => project === this.project() && this.icon.set(icon));
    void this.readSides(true, to);
  }

  /** The versions to choose from; `anew` also chooses the first two. */
  protected async readSides(anew: boolean, wanted = ''): Promise<void> {
    const project = this.project();
    this.clear();
    this.reading.set('sides');
    try {
      const query = new URLSearchParams({ repo: project });
      const sides = (await this.session.request(`coding/compare/sides?${query}`)) as CompareSides;
      if (project !== this.project()) return;
      this.sides.set(sides);
      if (anew) {
        const { from, to } = firstSides(sides);
        this.from.set(from);
        const has = wanted === 'checkout' || sides.worktrees.some((w) => wanted === `worktree:${w.name}`);
        this.to.set(has ? wanted : to);
      }
      this.compare();
    } catch {
      if (project !== this.project()) return;
      this.failed.set('sides');
      this.reading.set('');
    }
  }

  protected again(): void {
    const failed = this.failed();
    if (failed === 'projects') void this.readProjects();
    else if (failed === 'sides') void this.readSides(!this.sides());
    else this.compare();
  }

  protected pick(which: 'from' | 'to', side: string): void {
    this.commitWrong.set(false);
    if (side === 'commit') {
      this.commit.set('');
      this.asking.set(which);
      return;
    }
    this.asking.set(null);
    if (!side || side === this[which]()) return;
    this[which].set(side);
    this.compare();
  }

  protected useCommit(): void {
    const which = this.asking();
    const side = commitSide(this.commit());
    this.commitWrong.set(!side);
    if (which && side) this.pick(which, side);
  }

  protected swap(): void {
    const from = this.from();
    this.from.set(this.to());
    this.to.set(from);
    this.asking.set(null);
    this.compare();
  }

  protected setWay(way: string): void {
    this.way.set(way as CompareWay);
    this.compare();
  }

  private clear(): void {
    this.failed.set(null);
    this.comparison.set(null);
    this.moved.set(false);
    this.lost.set('');
    this.after = '';
    this.followed = false;
    this.show(null);
  }

  private show(place: number | null): void {
    this.place.set(place);
    this.note.set('');
    this.then.set('');
    this.texts.set(null);
  }

  private query(): string {
    return new URLSearchParams({
      repo: this.project(),
      from: this.from(),
      to: this.to(),
      way: this.way(),
    }).toString();
  }

  /** Compares what is chosen now. */
  protected compare(): void {
    this.clear();
    this.reading.set('versions');
    void this.run();
  }

  /** The same after the owner's press, and once: the open file stays open, its row gets the focus of the button that goes. */
  protected follow(): void {
    this.after = this.comparison()!.list;
    this.show(this.place());
    this.host.querySelector<HTMLElement>('.file.on')?.focus();
    this.reading.set('versions');
    void this.run();
  }

  protected toggle(place: number): void {
    this.followed = false;
    this.show(this.place() === place && !this.beside() ? null : place);
    void this.run();
  }

  /** Asks for one thing at a time, always what is chosen now: the base compares only two at a time, files included. */
  private async run(): Promise<void> {
    if (this.running) return;
    this.running = true;
    while (!this.gone) {
      const place = this.place();
      if (this.reading() === 'versions') await this.readVersions();
      else if (place !== null && !this.texts() && !this.note()) await this.readFile(place);
      else break;
    }
    this.running = false;
  }

  private async readVersions(): Promise<void> {
    const [query, after] = [this.query(), this.after];
    let answer: VersionComparison | number;
    try {
      answer = (await this.session.request(
        `coding/compare?${query}${after && `&after=${after}`}`,
      )) as VersionComparison;
    } catch (e) {
      answer = e instanceof RequestError ? e.status : 0;
    }
    // Another choice came meanwhile: that one is asked for next.
    if (this.reading() !== 'versions' || query !== this.query() || after !== this.after) return;
    this.reading.set('');
    // The file that is open now, which may be another than the one whose reading found the change.
    const open = after ? this.file() : undefined;
    this.clear();
    if (typeof answer === 'number') {
      this.failed.set(answer);
      return;
    }
    this.comparison.set(answer);
    this.moved.set(!!after);
    if (open) {
      this.followed = true;
      const place = answer.files.findIndex((file) => file.path === open.path);
      if (place < 0) this.lost.set(open.path);
      else this.show(place);
    } else if (!after && this.beside() && answer.files.length)
      this.show(
        Math.max(
          0,
          answer.files.findIndex((file) => !file.missing),
        ),
      );
  }

  private async readFile(place: number): Promise<void> {
    const comparison = this.comparison()!;
    const current = () => this.comparison() === comparison && this.place() === place;
    try {
      const file = (await this.session.request(
        `coding/compare/file?${this.query()}&list=${comparison.list}&n=${place}`,
      )) as FileComparison;
      if (!current()) return;
      const texts = shownTexts(file, this.lang());
      if (typeof texts === 'string') this.note.set(texts);
      else this.texts.set(texts);
    } catch (e) {
      if (!current()) return;
      const status = e instanceof RequestError ? e.status : 0;
      if (status === 409 && !this.followed) {
        // The list stays while the versions are compared once more, so the file and the focus on it are kept.
        this.after = comparison.list;
        this.reading.set('versions');
        return;
      }
      this.note.set(status === 409 ? this.t().vcRestless : this.t().vcFileFailed);
      if (status === 409) this.then.set('versions');
      else if (status === 404) this.then.set('sides');
    }
  }
}
