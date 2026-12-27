import { inject, Injectable } from '@angular/core';
import { Router, type CanDeactivateFn } from '@angular/router';

/** What holds text that is not saved: `leave` asks the owner, then does `then`. */
export interface HoldsText {
  unsaved(): boolean;
  leave(then: () => void): void;
}

/** F-174-T94: the editors open on this page. Another page of NERV asks them before it takes their text. */
@Injectable({ providedIn: 'root' })
export class UnsavedText {
  private readonly router = inject(Router);
  private readonly open = new Set<HoldsText>();
  /** Until the editor goes, by what this returns. */
  add(editor: HoldsText): () => void {
    this.open.add(editor);
    return () => void this.open.delete(editor);
  }
  /** False when an editor asks first; it goes to `url` once the owner drops the changes. */
  lets(url: string): boolean {
    const editor = [...this.open].find((e) => e.unsaved());
    editor?.leave(() => void this.router.navigateByUrl(url));
    return !editor;
  }
}

export const asksForUnsavedText: CanDeactivateFn<unknown> = (_page, _route, _state, next) =>
  inject(UnsavedText).lets(next.url);
