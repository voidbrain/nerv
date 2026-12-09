import { Component, effect, inject, input, output, signal, untracked } from '@angular/core';
import { messages } from './i18n';
import { keyed } from '../../src/dashboard-view.ts';
import { formatDate } from '../../src/dates.ts';
import { Session } from './session.ts';

type Messages = { [K in keyof (typeof messages)['en']]: string };
type ReminderKind = 'at' | 'all-day' | 'from-to' | 'from' | 'until';
interface Reminder {
  id: string;
  title: string;
  due: string;
  kind?: ReminderKind;
  end?: string | null;
  delivered: string | null;
  cancelled: string | null;
}
interface Page<T> {
  items: T[];
  next: number | null;
}

/** A datetime-local value (browser time) for an ISO time. */
function localInput(iso: string) {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * F-130-T17: the reminders of the simple page as their own component: the add form, the list with edit and cancel,
 * and its pages (/api/reminders/page, POST, PATCH and DELETE /api/reminders) through the shared Session of F-130-T01.
 * Rows are keyed by id, so an unchanged read leaves them in place. `reload` and every change re-read the first page, as before; `failed` gives
 * the page's alert its text ('' clears it).
 */
@Component({
  selector: 'nerv-reminders',
  host: { style: 'display: contents' },
  template: `<div class="section-heading"><h2>{{heading()}}</h2><span>{{reminders().length}} {{t().recorded}}</span></div><div class="grid"><section class="panel"><h3>{{t().keep}}</h3><label>{{t().what}}<input #title [placeholder]="t().example" maxlength="500"></label><label>{{t().when}} <small>{{t().browserTime}}</small><input #due type="datetime-local"></label><button (click)="add(title.value,due.value,title,due)">{{t().tie}}</button><p class="hint">{{t().delivery}}</p></section><section class="panel"><h3>{{t().horizon}}</h3>@for(r of reminders();track r.id){@if(editingId()!==r.id){<article class="reminder" [attr.data-reminder-id]="r.id"><div><strong>{{r.title}}</strong><p>{{formatReminder(r)}}</p><small>{{r.cancelled?t().cancelled:r.delivered?t().delivered:t().scheduled}}</small></div>@if(!r.cancelled&&!r.delivered){<div class="reminder-actions"><button class="quiet cancel-btn" (click)="cancel(r.id)" [attr.aria-label]="t().cancel+' '+r.title">×</button><button class="quiet edit-btn" (click)="startEdit(r)" [attr.aria-label]="t().edit+' '+r.title">{{t().edit}}</button></div>}</article>}@if(editingId()===r.id){<article class="reminder editing" [attr.data-reminder-id]="r.id"><form class="rem-edit" (submit)="saveEdit($event,r.id)" novalidate><label [attr.for]="'rem-edit-title-'+r.id">{{t().what}}</label><input [id]="'rem-edit-title-'+r.id" type="text" [value]="editTitle()" (input)="editTitle.set($any($event.target).value)" maxlength="500"><label [attr.for]="'rem-edit-due-'+r.id">{{t().when}} <small>{{t().browserTime}}</small></label><input [id]="'rem-edit-due-'+r.id" type="datetime-local" [value]="editDue()" (input)="editDue.set($any($event.target).value)"><div class="edit-actions"><button type="submit" class="save-btn">{{t().save}}</button><button type="button" class="quiet keep-btn" (click)="cancelEdit(r.id)">{{t().keepAsIs}}</button></div></form></article>}}@empty{<p class="empty">{{t().empty}}</p>}<div role="group" data-history="reminders" [attr.aria-label]="t().reminderPages"><button class="quiet" (click)="page(false)" [disabled]="before().length===1" [attr.aria-disabled]="paging()||busy()||before().length===1">{{t().previous}}</button><button class="quiet" (click)="page(true)" [disabled]="next()===null" [attr.aria-disabled]="paging()||busy()||next()===null">{{t().next}}</button></div></section></div>`,
})
export class RemindersPanel {
  private readonly session = inject(Session);
  readonly t = input.required<Messages>();
  readonly language = input.required<string>();
  readonly heading = input.required<string>();
  /** Changes when the page refreshes: the component re-reads the page it shows. */
  readonly reload = input(0);
  /** The page's own refresh runs: paging waits, as when one guard served the whole page. */
  readonly busy = input(false);
  readonly failed = output<string>();
  readonly reminders = signal<readonly Reminder[]>([]);
  readonly before = signal([0]);
  readonly next = signal<number | null>(null);
  readonly paging = signal(false);
  readonly editingId = signal<string | null>(null);
  readonly editTitle = signal('');
  readonly editDue = signal('');
  private revision = 0;

  constructor() {
    effect(() => {
      this.reload();
      untracked(() => void this.read([0]));
    });
  }

  /** F-166-T15: a reminder's day as NERV writes it (src/dates.ts), with its time. */
  formatReminder(r: Reminder) {
    const kind = r.kind ?? 'at';
    const lang = this.language() === 'it' ? 'it' : 'en';
    const d = (iso: string) => formatDate(iso, lang);
    if (kind === 'at') return `${d(r.due).short}, ${d(r.due).time}`;
    if (kind === 'all-day') return `${d(r.due).short} · ${this.t().allDay}`;
    if (kind === 'from-to') {
      const endHm = r.end ? d(r.end).time : '';
      return endHm ? `${d(r.due).short}, ${d(r.due).time}–${endHm}` : `${d(r.due).short}, ${d(r.due).time}`;
    }
    if (kind === 'from') return `${d(r.due).short} · ${this.t().fromTime} ${d(r.due).time}`;
    const target = r.end || r.due;
    return `${d(target).short} · ${this.t().untilTime} ${d(target).time}`;
  }

  /** Reads the page `before` names; a newer read wins. True when this read was the last one asked for. */
  private async read(before: number[]): Promise<boolean> {
    const revision = ++this.revision;
    this.paging.set(true);
    try {
      const page = (await this.session.request(
        'reminders/page' + (before.at(-1) ? '?before=' + before.at(-1) : ''),
      )) as Page<Reminder>;
      if (revision !== this.revision) return false;
      this.reminders.set(keyed(this.reminders(), page.items, (r) => r.id));
      this.next.set(page.next);
      this.before.set(before);
      const editing = this.editingId();
      if (editing && !page.items.some((x) => x.id === editing && !x.cancelled && !x.delivered))
        this.editingId.set(null);
      return true;
    } catch {
      if (revision === this.revision) this.failed.emit(this.t().connectionError);
      return false;
    } finally {
      if (revision === this.revision) this.paging.set(false);
    }
  }

  async page(next: boolean) {
    if (this.paging() || this.busy()) return;
    const focused = document.activeElement;
    const group = document.querySelector('[data-history=reminders]');
    const restoreFocus = focused instanceof HTMLButtonElement && group?.contains(focused);
    const stack = this.before();
    const cursor = this.next();
    if (next ? cursor === null : stack.length === 1) return;
    this.failed.emit('');
    await this.read(next ? [...stack, cursor!] : stack.slice(0, -1));
    if (restoreFocus)
      requestAnimationFrame(() => {
        if (document.activeElement === document.body || document.activeElement === focused) {
          const button = focused as HTMLButtonElement;
          (button.disabled ? group?.querySelector<HTMLButtonElement>('button:not(:disabled)') : button)?.focus();
        }
      });
  }

  startEdit(r: Reminder) {
    this.failed.emit('');
    this.editingId.set(r.id);
    this.editTitle.set(r.title);
    this.editDue.set(localInput(r.kind === 'until' && r.end ? r.end : r.due));
    requestAnimationFrame(() => {
      const input = document.getElementById('rem-edit-title-' + r.id) as HTMLInputElement | null;
      input?.focus();
    });
  }

  cancelEdit(id: string) {
    this.failed.emit('');
    this.editingId.set(null);
    this.focusEdit(id);
  }

  private focusEdit(id: string) {
    requestAnimationFrame(() => {
      const btn = document.querySelector<HTMLButtonElement>('[data-reminder-id="' + id + '"] .edit-btn');
      btn?.focus();
    });
  }

  /** A title and a future browser-time value the form can save, else the save error. */
  private valid(title: string, due: string) {
    if (
      !title ||
      title.length > 500 ||
      !due ||
      !Number.isFinite(new Date(due).getTime()) ||
      new Date(due).getTime() <= Date.now()
    ) {
      this.failed.emit(this.t().saveError);
      return false;
    }
    return true;
  }

  async saveEdit(event: Event, id: string) {
    event.preventDefault();
    this.failed.emit('');
    const title = this.editTitle().trim();
    const due = this.editDue();
    if (!this.valid(title, due)) return;
    const current = this.reminders().find((r) => r.id === id);
    if (!current) {
      this.editingId.set(null);
      return;
    }
    const patch: { title?: string; due?: string; end?: string } = {};
    if (title !== current.title) patch.title = title;
    const targetIso = current.kind === 'until' && current.end ? current.end : current.due;
    if (new Date(due).toISOString() !== new Date(targetIso).toISOString()) {
      const nextIso = new Date(due).toISOString();
      if (current.kind === 'until') {
        patch.end = nextIso;
      } else {
        patch.due = nextIso;
        if (current.kind === 'from-to' && current.end) {
          const span = Math.max(60_000, new Date(current.end).getTime() - new Date(current.due).getTime());
          if (new Date(nextIso).getTime() >= new Date(current.end).getTime()) {
            patch.end = new Date(new Date(nextIso).getTime() + span).toISOString();
          }
        }
      }
    }
    if (Object.keys(patch).length === 0) {
      this.cancelEdit(id);
      return;
    }
    try {
      await this.session.request('reminders/' + id, { method: 'PATCH', body: JSON.stringify(patch) });
      this.editingId.set(null);
      await this.read([0]);
      this.focusEdit(id);
    } catch {
      this.failed.emit(this.t().editError);
    }
  }

  async add(title: string, due: string, input: HTMLInputElement, dueInput?: HTMLInputElement) {
    this.failed.emit('');
    const trimmed = title.trim();
    if (!this.valid(trimmed, due)) return;
    try {
      await this.session.request('reminders', {
        method: 'POST',
        body: JSON.stringify({ title: trimmed, due: new Date(due).toISOString() }),
      });
      input.value = '';
      if (dueInput) dueInput.value = '';
      await this.read([0]);
    } catch {
      this.failed.emit(this.t().saveError);
    }
  }

  async cancel(id: string) {
    try {
      if (this.editingId() === id) this.editingId.set(null);
      await this.session.request('reminders/' + id, { method: 'DELETE' });
      await this.read([0]);
    } catch {
      this.failed.emit(this.t().cancelError);
    }
  }
}
