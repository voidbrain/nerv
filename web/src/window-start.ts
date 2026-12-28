import { computed, signal } from '@angular/core';
import { placeOfWindow, projectOf, startPlace, used, type Place } from '../../src/folder-order.ts';
import type { SavedWindow, TerminalList } from '../../src/terminal-view.ts';
import { readRecent, saveRecent } from './recent-folders.ts';

/** What the Coding page shows, as far as it says where a new window starts. */
interface Page {
  list(): TerminalList | null;
  windows(): readonly SavedWindow[];
  /** The place in `windows` of the one shown under the tabs of a narrow page; -1 on a wide one. */
  shownTab(): number;
}

/** F-174-T92: where a new window of the Coding page starts, and the folder its picker shows. */
export class WindowStart {
  private readonly page: Page;
  private readonly picked = signal('');
  /** The last places used on this device, for a page without windows. */
  readonly recent = signal<readonly string[]>(readRecent());
  /** What the owner did last: picked a folder above, or worked in a window. */
  private last: 'folder' | 'window' | undefined;
  /** The window the owner worked in last; under the tabs of a narrow page it is the one shown. */
  private active = '';
  /** Used last when the page opened: what is used since does not move the picker above. */
  private readonly before = this.recent().map(projectOf);
  readonly folder = computed(() => {
    const free = (this.page.list()?.folders ?? []).filter((f) => !f.readOnly);
    const used = this.before.find((id) => free.some((f) => f.id === id));
    return this.picked() || (used ?? (free.find((f) => !f.done) ?? free[0])?.id ?? '');
  });

  constructor(page: Page) {
    this.page = page;
  }

  pickFolder(folder: string): void {
    this.picked.set(folder);
    this.last = 'folder';
    this.uses(placeOfWindow({ folder } as SavedWindow));
  }
  /** Something in the windows took the focus. */
  entered(event: Event): void {
    this.last = 'window';
    const id = (event.target as Element).closest<HTMLElement>('.bx-wl-window')?.dataset.windowId;
    if (!id) return;
    this.active = id;
    this.usesWindow(id);
  }
  /** The place of this window is the one used last. */
  usesWindow(id: string): void {
    this.uses(this.placeOf(id));
  }
  /** Where a new window starts; the Git and the Database window and the comparison only know projects. */
  start(projectsOnly = false): Place | null {
    const tab = this.page.shownTab();
    const window = this.last === 'window' ? this.placeOf(tab < 0 ? this.active : this.page.windows()[tab]?.id) : null;
    const last = this.last === 'folder' ? placeOfWindow({ folder: this.picked() } as SavedWindow) : window;
    const there = (project: string) => this.page.list()?.folders.some((f) => f.id === project) === true;
    const at = startPlace(last, this.recent(), there, projectsOnly);
    this.uses(at);
    return at;
  }

  private placeOf(id: string | undefined): Place | null {
    const w = this.page.windows().find((x) => x.id === id);
    return w ? placeOfWindow(w) : null;
  }
  private uses(at: Place | null): void {
    if (!at || at.place === this.recent()[0]) return;
    this.recent.update((all) => used(all, at.place));
    saveRecent(this.recent());
  }
}
