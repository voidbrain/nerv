import { Component, computed, inject, output, signal } from '@angular/core';
import { BxAlert, BxDisclosure, BxSkeleton } from '@voidbrain/bricks/components';
import { BxDataTable, type TableColumn, type TableRow } from '@voidbrain/bricks/patterns';
import { formatDate } from '../../src/dates.ts';
import { inLanguage } from '../../src/notice-italian.ts';
import type { LookWhy, NextWhy, Plan, PlanLine } from '../../src/planner.ts';
import { Language } from './language.ts';
import { PLANNER_WORDS } from './planner-words.ts';
import { SECTION_STYLES } from './section-styles.ts';
import { Session } from './session.ts';

/** A plan is made once an hour: older than this, a round was missed. */
const LATE_MS = 3 * 3_600_000;

/**
 * F-256-T17: the planner's proposals above the Order tab's list: what comes next and what needs a look, each with its
 * reason in one line, when they were made, and the room on the subscriptions. It only reads: the order is the owner's.
 */
@Component({
  selector: 'nerv-planner-panel',
  imports: [BxAlert, BxDataTable, BxDisclosure, BxSkeleton],
  template: `
    <bx-disclosure [summary]="w().title" [(open)]="open">
      @if (failed()) {
        <bx-alert tone="warn" data-testid="pl-failed">{{ w().failed }} {{ failed() }}</bx-alert>
      } @else if (plan() === undefined) {
        <bx-skeleton [label]="w().loading" shape="row" [count]="3" />
      } @else {
        @if (plan(); as p) {
          @if (late()) {
            <bx-alert tone="warn" data-testid="pl-late">{{ w().late }}</bx-alert>
          }
          <p data-testid="pl-facts">{{ w().what }} {{ made() }}<br />{{ room() }}</p>
          @if (unread(); as said) {
            <bx-alert tone="warn" data-testid="pl-unread">{{ said }}</bx-alert>
          }
          @if (p.next.length) {
            <bx-data-table data-testid="pl-next" [label]="w().next" [columns]="columns(w().next)" [rows]="rows(p.next)"
              (cellAction)="openStep.emit($event.actionId)" />
          } @else {
            <p>{{ w().nothingNext }}</p>
          }
          @if (p.look.length) {
            <bx-data-table data-testid="pl-look" [label]="w().look" [columns]="columns(w().look)" [rows]="rows(p.look)"
              (cellAction)="openStep.emit($event.actionId)" />
          } @else {
            <p>{{ w().nothingLook }}</p>
          }
        } @else {
          <p data-testid="pl-none">{{ w().none }}</p>
        }
      }
    </bx-disclosure>
  `,
  styles: SECTION_STYLES,
})
export class PlannerPanel {
  readonly openStep = output<string>();
  private readonly session = inject(Session);
  private readonly language = inject(Language);
  protected readonly w = computed(() => PLANNER_WORDS[this.language.lang()]);
  protected readonly open = signal(true);
  protected readonly plan = signal<Plan | null | undefined>(undefined);
  protected readonly failed = signal('');

  constructor() {
    void this.read();
  }
  private async read(): Promise<void> {
    try {
      this.plan.set(((await this.session.request('live-index/plan')) as { plan: Plan | null }).plan);
    } catch (e) {
      this.failed.set(e instanceof Error ? e.message : 'Request failed');
    }
  }

  protected readonly late = computed(() => Date.now() - Date.parse(this.plan()!.at) > LATE_MS);
  private day(at: string | null | undefined): string {
    return at ? formatDate(at, this.language.lang()).short : '–';
  }
  private moment(at: string): string {
    const d = formatDate(at, this.language.lang());
    return `${d.short}, ${d.time}`;
  }
  protected readonly made = computed(() => `${this.w().made.replace('{when}', this.moment(this.plan()!.at))}.`);
  protected readonly room = computed(() => {
    const w = this.w();
    const all = this.plan()!.room.map((r) => {
      const words = r.full ? w.full : r.left === null ? w.unmeasured : w.left;
      const until = r.full && r.until ? ` ${w.until.replace('{when}', this.moment(r.until))}` : '';
      return words.replace('{name}', r.provider).replace('{n}', String(r.left)) + until;
    });
    return all.length ? `${w.room} ${all.join(' · ')}` : '';
  });

  protected readonly unread = computed(() => {
    const w = this.w();
    const names = (this.plan()!.unread ?? []).map((u) => {
      const [what, name] = u.split(':');
      return what === 'findings'
        ? name
          ? w.findingsOf.replace('{name}', name)
          : w.findings
        : u === 'usage'
          ? w.usage
          : u;
    });
    return names.length ? w.unread.replace('{names}', names.join(', ')) : '';
  });

  protected columns(first: string): TableColumn[] {
    const w = this.w();
    return [
      { id: 'title', label: first, wrap: true },
      { id: 'why', label: w.why, wrap: true },
      { id: 'hours', label: w.hours },
      { id: 'step', label: w.step },
    ];
  }
  protected rows(lines: readonly PlanLine<NextWhy | LookWhy>[]): TableRow[] {
    const w = this.w();
    return lines.map((l, i) => {
      const more = lines[i + 1]?.why === l.why ? 0 : this.plan()!.more[l.why];
      const why = w.reasons[l.why]
        .replace('{n}', String(l.n))
        .replace('{of}', String(l.of))
        .replace('{area}', l.area ?? '')
        .replace('{since}', this.day(l.since));
      return {
        id: `${l.why} ${l.step ?? `${l.project} ${l.title}`}`,
        cells: {
          // A finding has no step, and is kept in English.
          title: [l.project, l.step ? l.title || w.unlisted : inLanguage(l.title, this.language.lang())]
            .filter((x) => x)
            .join(' · '),
          why: more ? `${why} (${w.more.replace('{n}', String(more))})` : why,
          hours: l.hours === null ? '–' : `${l.hours} h`,
          step: l.step
            ? {
                kind: 'actions',
                actions: [
                  {
                    id: l.step,
                    label: l.step.slice(l.step.indexOf(':') + 1),
                    name: `${l.step.slice(l.step.indexOf(':') + 1)}: ${w.open}`,
                  },
                ],
              }
            : '–',
        },
      };
    });
  }
}
