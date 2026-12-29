import { Component, computed, effect, inject, input, model, output, signal } from '@angular/core';
import { BxAlert, BxDisclosure, BxSkeleton } from '@voidbrain/bricks/components';
import { BxDataTable, type TableCell, type TableColumn, type TableRow } from '@voidbrain/bricks/patterns';
import { DUTIES, enforcement, RHYTHMS, ROLES, type Doer, type ProjectRole } from '../../src/keeper-duties.ts';
import { roleState, type LastDone, type RoleState, type RoleTimes } from '../../src/role-times.ts';
import type { LiveIndexHealthView } from '../../src/workshop-health.ts';
import { ageCell } from './age-cell.ts';
import { Language } from './language.ts';
import { ROLES_WORDS } from './roles-words.ts';
import { SECTION_STYLES } from './section-styles.ts';
import { Session } from './session.ts';

/** What waits for something comes first. */
const ORDER: readonly RoleState[] = ['open', 'part', 'unproven', 'late', 'unknown', 'filled'];

/**
 * F-256-T15: the Summary's Roles section, drawn from the table of roles and duties (src/keeper-duties.ts): what each
 * role does, who does it, and when it was last seen done or that it is open; a line opens its duties. An open role is
 * never green, and a time nobody could read is said (`roleState`).
 */
@Component({
  selector: 'nerv-roles-map',
  imports: [BxAlert, BxDataTable, BxDisclosure, BxSkeleton],
  template: `
    <bx-disclosure [summary]="w().title" [(open)]="open">
      @if (times(); as t) {
        @if (t.failed) {
          <bx-alert tone="warn" data-testid="ro-failed">{{ w().failed }} {{ t.failed }}</bx-alert>
        }
        <bx-alert data-testid="ro-all" [tone]="notFilled() ? 'warn' : 'ok'">{{ headline() }}</bx-alert>
        <bx-data-table
          data-testid="ro-roles"
          [label]="w().title"
          [columns]="columns()"
          [rows]="rows()"
          [rowPanel]="panel"
          (cellAction)="openStep.emit('nerv:' + $event.actionId)"
        />
      } @else {
        <bx-skeleton [label]="w().loading" shape="row" [count]="3" />
      }
      <ng-template #panel let-row>
        @if (byId.get(row.id); as r) {
          <p data-testid="ro-never">
            {{ w().never }} {{ r.never[language.lang()] }}
            <br />
            {{ w().when }}: {{ r.when.say[language.lang()] }}
            <br />
            @if (r.held; as h) {
              @if ('refusedBy' in h) {
                {{ w().heldBy }} {{ h.refusedBy }}
                <br />
              }
            }
            {{ w().outside }} {{ r.outside[language.lang()] }}
            <br />
            @if (r.seen; as s) {
              {{ w().seen }} {{ s.how[language.lang()] }}
            } @else {
              {{ w().notSeen }}
            }
          </p>
          @if (dutyRows(r.id); as duties) {
            @if (duties.length) {
              <bx-data-table
                data-testid="ro-duties"
                [label]="w().duties + ' · ' + r.name[language.lang()]"
                [columns]="dutyColumns()"
                [rows]="duties"
              />
            } @else {
              <p>{{ w().noDuties }}</p>
            }
          }
        }
      </ng-template>
    </bx-disclosure>
  `,
  styles: SECTION_STYLES,
})
export class RolesMap {
  /** The live index's project health: each new answer of it is a refresh, and the times are read again. */
  readonly view = input<LiveIndexHealthView | null>(null);
  readonly open = model(true);
  readonly openStep = output<string>();
  private readonly session = inject(Session);
  protected readonly language = inject(Language);
  protected readonly w = computed(() => ROLES_WORDS[this.language.lang()]);
  protected readonly byId = new Map(ROLES.map((r) => [r.id, r]));
  protected readonly times = signal<(RoleTimes & { failed?: string }) | null>(null);
  private readonly now = signal(new Date());
  private reads = 0;

  constructor() {
    effect(() => {
      if (this.view()) void this.read();
    });
  }

  private async read(): Promise<void> {
    const mine = ++this.reads;
    let answer: RoleTimes & { failed?: string };
    try {
      answer = (await this.session.request('live-index/roles')) as RoleTimes;
    } catch (e) {
      answer = { roles: {}, duties: {}, failed: e instanceof Error ? e.message : 'Request failed' };
    }
    if (mine !== this.reads) return;
    this.now.set(new Date());
    this.times.set(answer);
  }

  private state(r: ProjectRole): RoleState {
    return roleState(r, this.times()?.roles[r.id], this.now());
  }
  protected readonly notFilled = computed(() => ROLES.filter((r) => this.state(r) !== 'filled').length);
  /** How many roles are in each state, what is open first, so nothing looks done that is not. */
  protected readonly headline = computed(() => {
    if (!this.notFilled()) return this.w().allFilled;
    return ORDER.map((state) => ({ state, n: ROLES.filter((r) => this.state(r) === state).length }))
      .filter(({ n }) => n)
      .map(({ state, n }) => `${this.w().states[state]}: ${n}`)
      .join(' · ');
  });

  protected readonly columns = computed((): TableColumn[] => {
    const w = this.w();
    return [
      { id: 'role', label: w.role, sortable: true },
      { id: 'state', label: w.state, hint: w.stateHint, sortable: true },
      { id: 'does', label: w.does, wrap: true },
      { id: 'when', label: w.when, hint: w.whenHint, sortable: true },
      { id: 'enforced', label: w.enforced, hint: w.enforcedHint, sortable: true },
      { id: 'reach', label: w.reach, hint: w.reachHint, sortable: true },
      { id: 'who', label: w.who, sortable: true },
      { id: 'last', label: w.last, hint: w.lastHint, sortable: true },
      { id: 'step', label: w.step, hint: w.stepHint },
    ];
  });

  protected readonly rows = computed((): TableRow[] => {
    const w = this.w();
    const lang = this.language.lang();
    return ORDER.flatMap((state) => ROLES.filter((r) => this.state(r) === state)).map((r) => {
      const state = this.state(r);
      const last = this.times()?.roles[r.id];
      return {
        id: r.id,
        expandable: true,
        cells: {
          role: r.name[lang],
          state: {
            kind: 'text',
            label: w.states[state],
            icon: state === 'filled' ? 'check' : 'warning',
            tone: state === 'filled' ? 'ok' : 'warn',
          },
          does: r.does[lang],
          when: { kind: 'text', label: w.rhythms[r.when.rhythm], hint: r.when.say[lang], tip: true },
          enforced: w.enforcements[enforcement(r)],
          reach: w.reaches[r.reach],
          who: r.by ? this.who(r.by) : w.nobody,
          last: state === 'open' ? '–' : r.seen && 'check' in r.seen.evidence ? w.byTest : this.age(last),
          step: r.step ? { kind: 'actions', actions: [{ id: r.step, label: w.openStep }] } : '–',
        },
        sort: {
          state: ORDER.indexOf(state),
          when: RHYTHMS.indexOf(r.when.rhythm),
          last: last?.at ? Date.parse(last.at) : 0,
        },
      };
    });
  });

  private who(by: readonly Doer[]): string {
    return by.map((b) => this.w().doers[b]).join(' · ');
  }

  private age(last: LastDone | undefined): TableCell {
    const more = last?.unread ? ` · ${this.w().notRead.replace('{n}', String(last.unread))}` : '';
    return ageCell(last?.at ?? null, this.now(), this.language.lang(), this.w(), more);
  }

  protected readonly dutyColumns = computed((): TableColumn[] => {
    const w = this.w();
    return [
      { id: 'duty', label: w.duty, wrap: true },
      { id: 'who', label: w.who },
      { id: 'last', label: w.last, hint: w.lastHint },
    ];
  });

  protected dutyRows(role: string): TableRow[] {
    return DUTIES.filter((d) => d.role === role).map((d) => ({
      id: d.id,
      cells: {
        duty: d.what[this.language.lang()],
        who: this.who([d.by]),
        last: d.look ? this.age(this.times()?.duties[d.id]) : this.w().noRecord,
      },
    }));
  }
}
