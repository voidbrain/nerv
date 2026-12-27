import { NgTemplateOutlet } from '@angular/common';
import { Component, computed, effect, ElementRef, inject, input, signal, untracked } from '@angular/core';
import { BxButton, BxCard, BxListRow } from '@voidbrain/bricks/components';
import { sameValue } from '../../src/dashboard-view.ts';
import { formatDate } from '../../src/dates.ts';
import { reminderIn, reminderWhen } from '../../src/home-view.ts';
import { Language } from './language.ts';
import { LiveFeed, type ComingReminder } from './live-feed.ts';
import { Session } from './session.ts';

/** A datetime-local value (browser time) for an ISO time. */
function localInput(iso: string) {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** How many show before Show all. */
const SHOWN = 3;

/**
 * F-130-T17, F-130-T33: Coming up on Home: the next reminders, earliest first, from the live feed, with New reminder,
 * Edit and Cancel (POST, PATCH and DELETE /api/reminders). Show all reads the rest from /api/reminders/page. Rows are
 * keyed by id, so an unchanged read leaves them in place.
 */
@Component({
  selector: 'nerv-reminders',
  imports: [BxButton, BxCard, BxListRow, NgTemplateOutlet],
  template: `
    @if (embedded()) {
      <bx-button class="new" size="sm" variant="secondary" [expanded]="adding()" (pressed)="startAdd()">{{ t().hmNew }}</bx-button>
      <ng-container [ngTemplateOutlet]="body" />
    } @else {
      <bx-card [heading]="t().hmNext" [headingLevel]="2">
        <bx-button bx-card-meta class="new" size="sm" variant="secondary" [expanded]="adding()" (pressed)="startAdd()">{{ t().hmNew }}</bx-button>
        <ng-container [ngTemplateOutlet]="body" />
      </bx-card>
    }
    <ng-template #body>
      @if (problem(); as text) {
        <p role="alert" class="bad">{{ text }}</p>
      }
      @if (adding()) {
        <form class="edit add" novalidate (submit)="$event.preventDefault(); add(what.value, when.value)">
          <label>{{ t().what }}<input #what type="text" maxlength="500" [placeholder]="t().example" /></label>
          <label>{{ t().when }} <small>{{ t().browserTime }}</small><input #when type="datetime-local" /></label>
          <p class="acts">
            <bx-button type="submit" size="sm" variant="primary">{{ t().tie }}</bx-button>
            <bx-button size="sm" variant="secondary" (pressed)="stopAdd()">{{ t().hmClose }}</bx-button>
          </p>
        </form>
      }
      <div class="rows">
        @for (r of shown(); track r.id) {
          <div [attr.data-reminder-id]="r.id">
            @if (editing() === r.id) {
              <form class="edit rem-edit" novalidate (submit)="$event.preventDefault(); save(r, what.value, when.value)">
                <label>{{ t().what }}<input #what type="text" maxlength="500" [value]="r.title" /></label>
                <label>{{ t().when }} <small>{{ t().browserTime }}</small><input #when type="datetime-local" [value]="local(r)" /></label>
                <p class="acts">
                  <bx-button type="submit" size="sm" variant="primary">{{ t().save }}</bx-button>
                  <bx-button class="keep-btn" size="sm" variant="secondary" (pressed)="stopEdit(r.id)">{{ t().keepAsIs }}</bx-button>
                </p>
              </form>
            } @else {
              <bx-list-row [label]="r.title" [detail]="at(r)">
                <span bx-list-row-trailing class="acts">
                  <time class="bx-sr-only" [attr.datetime]="target(r)">{{ full(r) }}</time>
                  <bx-button class="edit-btn" size="sm" variant="ghost" [ariaLabel]="t().edit + ' ' + r.title" (pressed)="startEdit(r.id)">{{ t().edit }}</bx-button>
                  <bx-button class="cancel-btn" size="sm" variant="ghost" [ariaLabel]="t().cancel + ' ' + r.title" (pressed)="cancel(r.id)">{{ t().cancel }}</bx-button>
                </span>
              </bx-list-row>
            }
          </div>
        } @empty {
          <p class="muted">{{ t().hmNoReminders }}</p>
        }
      </div>
      @if (pending() > ${SHOWN}) {
        <bx-button class="all" size="sm" variant="ghost" [expanded]="every()" (pressed)="toggleAll()">{{
          every() ? t().hmFewer : t().hmAll.replace('{n}', '' + pending())
        }}</bx-button>
      }
    </ng-template>
  `,
  styles: `
    :host {
      display: block;
      min-width: 0;
    }
    p {
      margin: 0;
      color: inherit;
      font-size: 14px;
      line-height: 1.5;
    }
    .muted {
      color: var(--muted);
      font-size: 13px;
    }
    .bad {
      color: var(--danger);
      margin-bottom: 8px;
    }
    .rows {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: 6px;
    }
    .acts {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      align-items: center;
    }
    .edit {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: 10px;
      padding: 12px;
      border: 1px solid var(--border);
      border-radius: 4px;
      background: var(--panel2);
    }
    .add {
      margin-bottom: 8px;
    }
    label {
      margin: 0;
      color: var(--text);
      font-size: 13px;
    }
    small {
      color: var(--muted);
    }
    input {
      display: block;
      width: 100%;
      min-width: 0;
      margin-top: 4px;
      padding: 6px 8px;
      border: 1px solid var(--border);
      border-radius: 4px;
      background: var(--bg);
      color: var(--text);
      font-size: 14px;
    }
    input[type='datetime-local'] {
      min-height: 34px;
    }
    @media (max-width: 850px), (pointer: coarse) {
      input {
        font-size: var(--control-font);
      }
    }
    .all {
      display: block;
      margin-top: 6px;
    }
  `,
})
export class RemindersPanel {
  private readonly session = inject(Session);
  private readonly feed = inject(LiveFeed);
  private readonly lang = inject(Language);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  protected readonly t = this.lang.t;
  /** Drawn inside another panel (Coming up on /full): no card of its own, and how far away each one is. */
  readonly embedded = input(false);
  protected readonly adding = signal(false);
  protected readonly editing = signal<string | null>(null);
  protected readonly problem = signal('');
  /** Show all is on, and every pending reminder once it is read. */
  protected readonly every = signal(false);
  private readonly rest = signal<readonly ComingReminder[]>([], { equal: sameValue });
  private readonly coming = computed(() => this.feed.history()?.reminders ?? []);
  protected readonly pending = computed(() => this.feed.history()?.pending ?? 0);
  protected readonly shown = computed(() => {
    const all =
      this.every() && this.pending() > this.coming().length && this.rest().length ? this.rest() : this.coming();
    return this.every() ? all : all.slice(0, SHOWN);
  });

  constructor() {
    effect(() => {
      this.feed.history(); // read again when the feed changes
      if (this.every()) untracked(() => void this.readAll());
    });
  }

  protected at(r: ComingReminder): string {
    const when = reminderWhen(r, new Date(), this.lang.lang());
    return this.embedded() ? `${when} · ${reminderIn(this.target(r), new Date(), this.lang.lang())}` : when;
  }
  /** The time the owner edits: an "until" reminder's end, else when it is due. */
  protected target(r: ComingReminder): string {
    return r.kind === 'until' && r.end ? r.end : r.due;
  }
  protected full(r: ComingReminder): string {
    return formatDate(this.target(r), this.lang.lang()).full;
  }
  protected local(r: ComingReminder): string {
    return localInput(this.target(r));
  }

  protected toggleAll(): void {
    this.every.update((on) => !on);
  }

  /** The feed carries the next ten; beyond them the pages, newest first, are read until every pending one is in. */
  private async readAll(): Promise<void> {
    if (this.pending() <= this.coming().length) return;
    try {
      const found: ComingReminder[] = [];
      let before: number | null = 0;
      do {
        const page = (await this.session.request('reminders/page?limit=50' + (before ? '&before=' + before : ''))) as {
          items: (ComingReminder & { delivered: unknown; cancelled: unknown })[];
          next: number | null;
        };
        for (const r of page.items)
          if (!r.delivered && !r.cancelled)
            found.push({ id: r.id, title: r.title, due: r.due, kind: r.kind, end: r.end });
        before = page.next;
      } while (before !== null && found.length < this.pending());
      this.rest.set(found.sort((a, b) => a.due.localeCompare(b.due)));
    } catch {
      this.problem.set(this.t().connectionError);
    }
  }

  protected startAdd(): void {
    this.problem.set('');
    this.adding.set(true);
    this.focus('.add input');
  }
  protected stopAdd(): void {
    this.problem.set('');
    this.adding.set(false);
    this.focus('.new button');
  }
  protected startEdit(id: string): void {
    this.problem.set('');
    this.editing.set(id);
    this.focus('.rem-edit input');
  }
  protected stopEdit(id: string): void {
    this.problem.set('');
    this.editing.set(null);
    this.focus(`[data-reminder-id="${id}"] .edit-btn button`);
  }
  /** Focus follows what a press opened or closed, once it is drawn. */
  private focus(selector: string): void {
    requestAnimationFrame(() => this.host.nativeElement.querySelector<HTMLElement>(selector)?.focus());
  }

  /** A title and a future browser-time value the form can save, else the save error. */
  private valid(title: string, due: string): boolean {
    const at = new Date(due).getTime();
    const good = !!title && title.length <= 500 && Number.isFinite(at) && at > Date.now();
    this.problem.set(good ? '' : this.t().saveError);
    return good;
  }

  protected async add(what: string, due: string): Promise<void> {
    const title = what.trim();
    if (!this.valid(title, due)) return;
    try {
      await this.session.request('reminders', {
        method: 'POST',
        body: JSON.stringify({ title, due: new Date(due).toISOString() }),
      });
      await this.feed.refresh(['history']);
      this.stopAdd();
    } catch {
      this.problem.set(this.t().saveError);
    }
  }

  protected async save(r: ComingReminder, what: string, due: string): Promise<void> {
    const title = what.trim();
    if (!this.valid(title, due)) return;
    const patch: { title?: string; due?: string; end?: string } = {};
    if (title !== r.title) patch.title = title;
    if (due !== this.local(r)) {
      const at = new Date(due).toISOString();
      if (r.kind === 'until') patch.end = at;
      else {
        patch.due = at;
        // A from-to reminder moved past its end keeps its length.
        if (r.kind === 'from-to' && r.end && at >= r.end)
          patch.end = new Date(Date.parse(at) + Math.max(60_000, Date.parse(r.end) - Date.parse(r.due))).toISOString();
      }
    }
    if (!Object.keys(patch).length) return this.stopEdit(r.id);
    try {
      await this.session.request('reminders/' + r.id, { method: 'PATCH', body: JSON.stringify(patch) });
      await this.feed.refresh(['history']);
      this.stopEdit(r.id);
    } catch {
      this.problem.set(this.t().editError);
    }
  }

  protected async cancel(id: string): Promise<void> {
    this.problem.set('');
    try {
      await this.session.request('reminders/' + id, { method: 'DELETE' });
      await this.feed.refresh(['history']);
      this.focus('.new button');
    } catch {
      this.problem.set(this.t().cancelError);
    }
  }
}
