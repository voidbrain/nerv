import { Component, computed, DestroyRef, inject, signal } from '@angular/core';
import { BxAlert, BxDisclosure } from '@voidbrain/bricks/components';
import { BxDataTable, type TableCellActionEvent, type TableColumn, type TableRow } from '@voidbrain/bricks/patterns';
import type { UnitView } from '../../src/updater-role.ts';
import { ageCell } from './age-cell.ts';
import { Language } from './language.ts';
import { lookCell } from './looks-cells.ts';
import { LOOKS_WORDS } from './looks-words.ts';
import { Session } from './session.ts';
import { VERSIONS_WORDS } from './versions-words.ts';

const READ_EVERY_MS = 60_000;
const short = (commit: string | null) => commit?.slice(0, 9) ?? '–';

/**
 * F-256-T18: on the Health card, which version of each app and service runs, which one is on main and passed, since when
 * it is behind, how its last update ended, and the owner's permission for each.
 */
@Component({
  selector: 'nerv-versions-looks',
  imports: [BxAlert, BxDataTable, BxDisclosure],
  template: `
    <bx-disclosure [summary]="w().title" [open]="true" data-testid="vl">
      @if (failed(); as why) {
        <bx-alert tone="warn" data-testid="vl-failed">{{ why }}</bx-alert>
      }
      @if (rows().length) {
        <bx-data-table
          data-testid="vl-rows"
          [label]="w().title"
          [columns]="columns()"
          [rows]="rows()"
          (cellAction)="press($event)"
        />
      } @else if (read()) {
        <bx-alert tone="warn" data-testid="vl-none">{{ w().none }}</bx-alert>
      }
    </bx-disclosure>
  `,
  styles: `
    :host {
      display: block;
      min-width: 0;
      margin-block-start: var(--bx-space-2);
    }
    bx-data-table {
      display: block;
      position: relative;
      margin-block-start: var(--bx-space-2);
    }
  `,
})
export class VersionsLooks {
  private readonly session = inject(Session);
  private readonly language = inject(Language);
  protected readonly w = computed(() => VERSIONS_WORDS[this.language.lang()]);
  protected readonly read = signal(false);
  protected readonly failed = signal('');
  private readonly units = signal<readonly UnitView[]>([]);
  private readonly now = signal(new Date());

  constructor() {
    void this.ask('updater');
    const timer = setInterval(() => void this.ask('updater'), READ_EVERY_MS);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }

  private async ask(path: string, body?: object): Promise<void> {
    try {
      const init = body ? { method: 'POST', body: JSON.stringify(body) } : undefined;
      const { units } = (await this.session.request(path, init)) as { units: UnitView[] | null };
      this.units.set(units ?? []);
      this.failed.set('');
    } catch (e) {
      this.failed.set(e instanceof Error ? e.message : 'Request failed');
    }
    this.now.set(new Date());
    this.read.set(true);
  }

  protected press({ rowId: unit, actionId }: TableCellActionEvent): void {
    void (actionId === 'start'
      ? this.ask('updater/start', { unit })
      : this.ask('updater/allow', { unit, allowed: actionId === 'allow' }));
  }

  protected readonly columns = computed((): TableColumn[] => {
    const w = this.w();
    return [
      { id: 'name', label: w.name, sortable: true, emphasis: true },
      { id: 'state', label: LOOKS_WORDS[this.language.lang()].state, sortable: true },
      { id: 'running', label: w.running },
      { id: 'newest', label: w.newest, hint: w.newestHint },
      { id: 'behind', label: w.behind, sortable: true },
      { id: 'last', label: LOOKS_WORDS[this.language.lang()].last, sortable: true },
      { id: 'update', label: w.update, wrap: true },
      { id: 'allowed', label: w.allowed, hint: w.allowedHint },
      { id: 'act', label: w.act },
    ];
  });

  /** Why it was not read, what stands in its way and how its last update ended. */
  private updateText(u: UnitView): string {
    const w = this.w();
    const ended = u.last && (u.last.proven ? w.runs[u.last.state] : w.notProven).replace('{to}', short(u.last.to));
    return (
      [u.look.why, u.hold && u.behind ? `${w.waits} ${u.hold}` : null, ended, u.last?.why].filter(Boolean).join(' ') ||
      '–'
    );
  }

  protected readonly rows = computed((): TableRow[] =>
    this.units().map((u) => {
      const w = this.w();
      const language = this.language.lang();
      const named = (id: string, label: string) => ({ id, label, name: `${label}: ${u.name}` });
      const actions = [
        named(u.allowed ? 'forbid' : 'allow', u.allowed ? w.forbid : w.allow),
        ...(u.startable && u.behind ? [named('start', w.start)] : []),
      ];
      return {
        id: u.id,
        cells: {
          name: u.name,
          state: lookCell(u.look.state, language),
          running: short(u.running),
          newest: short(u.newest),
          behind: u.behind ? ageCell(u.behind, this.now(), language, LOOKS_WORDS[language]) : w.current,
          last: ageCell(u.look.at, this.now(), language, LOOKS_WORDS[language]),
          update: this.updateText(u),
          allowed: u.allowed ? w.yes : w.no,
          act: { kind: 'actions', actions },
        },
        sort: {
          behind: u.behind ? Date.parse(u.behind) : Number.MAX_SAFE_INTEGER,
          last: u.look.at ? Date.parse(u.look.at) : 0,
        },
      };
    }),
  );
}
