import { Component, computed, effect, inject, input, model, signal } from '@angular/core';
import { BxAlert, BxDisclosure, BxSkeleton } from '@voidbrain/bricks/components';
import { BxDataTable, type TableCell, type TableColumn, type TableRow } from '@voidbrain/bricks/patterns';
import { formatDate } from '../../src/dates.ts';
import { DUTIES, type FindingKind } from '../../src/keeper-duties.ts';
import { plainFinding } from '../../src/keeper-day.ts';
import { BEHIND, notGreen, openRules, plainRule, type ProjectRules, type RulesMapView } from '../../src/rules-view.ts';
import { repoMark, type RepoName } from '../../src/workshop-cards.ts';
import type { LiveIndexHealthView } from '../../src/workshop-health.ts';
import { ageCell } from './age-cell.ts';
import { Language } from './language.ts';
import { proceduresText, RULES_WORDS } from './rules-words.ts';
import { SECTION_STYLES } from './section-styles.ts';
import { Session } from './session.ts';

/** The rule is the table's one column that wraps: a longer answer is cut here, whole in its tip. */
const BEHIND_UP_TO = 48;

const behindCell = (behind: string): TableCell =>
  behind.length > BEHIND_UP_TO
    ? { kind: 'text', label: behind.slice(0, BEHIND_UP_TO - 1).trimEnd() + '…', hint: behind, tip: true }
    : behind || '–';

/**
 * F-256-T14: the Summary's Rules section: a line per project with what stands behind its rules, the CI of its main and
 * how old the reading is; a line opens every rule. All green only when every project is (`notGreen`).
 */
@Component({
  selector: 'nerv-rules-map',
  imports: [BxAlert, BxDataTable, BxDisclosure, BxSkeleton],
  template: `
    <bx-disclosure [summary]="w().title" [(open)]="open">
      @if (map(); as m) {
        @if (m.state !== 'ready') {
          <bx-alert tone="warn" data-testid="rm-failed">{{ w().failed }} {{ m.state === 'failed' ? m.reason : '' }}</bx-alert>
        } @else if (!m.projects.length) {
          <bx-alert tone="warn">{{ w().none }}</bx-alert>
        } @else {
          <bx-alert data-testid="rm-all" [tone]="bad() ? 'warn' : 'ok'">{{ headline() }}</bx-alert>
          @if (notCounted(); as n) {
            <p data-testid="rm-not-counted">{{ w().notCounted.replace('{n}', '' + n) }}</p>
          }
          <bx-data-table
            data-testid="rm-projects"
            [label]="w().title"
            [columns]="columns()"
            [rows]="rows()"
            [rowPanel]="panel"
          />
        }
      } @else {
        <bx-skeleton [label]="w().loading" shape="row" [count]="3" />
      }
      <ng-template #panel let-row>
        @if (byRepo().get(row.id); as p) {
          @if (p.keeper?.findings?.length) {
            <bx-data-table
              data-testid="rm-findings"
              [label]="w().finding + ' · ' + name(p.repo)"
              [columns]="findingColumns()"
              [rows]="findingRows(p)"
            />
          }
          @if (keeperUnread(p); as u) {
            <p data-testid="rm-keeper-unread">{{ u }}</p>
          }
          @if ('unread' in p) {
            <p data-testid="rm-unread">{{ w().notRead }} {{ p.unread }}</p>
          } @else {
            <p>{{ readAt(p) }}</p>
            <bx-data-table
              data-testid="rm-rules"
              [label]="w().title + ' · ' + name(p.repo)"
              [columns]="ruleColumns()"
              [rows]="ruleRows(p)"
            />
          }
        }
      </ng-template>
    </bx-disclosure>
  `,
  styles: SECTION_STYLES,
})
export class RulesMap {
  /** The live index's project health: each new answer of it is a refresh, and the rules are read again. */
  readonly view = input<LiveIndexHealthView | null>(null);
  readonly repos = input<readonly RepoName[]>([]);
  readonly open = model(true);
  private readonly session = inject(Session);
  private readonly language = inject(Language);
  protected readonly w = computed(() => RULES_WORDS[this.language.lang()]);
  protected readonly map = signal<RulesMapView | null>(null);
  /** When the answer came: how old each reading is, and whether it is still good, is told from it. */
  private readonly now = signal(new Date());
  private reads = 0;

  constructor() {
    effect(() => {
      if (this.view()) void this.read();
    });
  }

  private async read(): Promise<void> {
    const mine = ++this.reads;
    let answer: RulesMapView;
    try {
      answer = (await this.session.request('live-index/rules')) as RulesMapView;
    } catch (e) {
      answer = { state: 'failed', reason: e instanceof Error ? e.message : 'Request failed' };
    }
    if (mine !== this.reads) return;
    this.now.set(new Date());
    this.map.set(answer);
  }

  private readonly projects = computed((): readonly ProjectRules[] => {
    const m = this.map();
    return m?.state === 'ready' ? m.projects : [];
  });
  protected readonly byRepo = computed(() => new Map(this.projects().map((p) => [p.repo, p])));
  protected readonly bad = computed(() => this.projects().filter((p) => notGreen(p, this.now()).length).length);
  protected readonly notCounted = computed(
    () => this.projects().filter((p) => !('unread' in p) && !p.procedures).length,
  );
  protected readonly headline = computed(() =>
    this.bad()
      ? this.w().notGreen.replace('{n}', String(this.bad())).replace('{all}', String(this.projects().length))
      : this.w().allGreen,
  );
  protected name(repo: string): string {
    return repoMark(this.repos(), repo).name;
  }

  protected readonly columns = computed((): TableColumn[] => {
    const w = this.w();
    const number = (id: 'open' | 'check' | 'judgement' | 'text'): TableColumn => ({
      id,
      ...w.counts[id],
      align: 'end',
      sortable: true,
    });
    return [
      { id: 'project', label: w.project, sortable: true },
      { id: 'state', label: w.state, sortable: true },
      { id: 'rules', label: w.rules, align: 'end', sortable: true },
      ...(['open', 'check', 'judgement', 'text'] as const).map(number),
      { id: 'procedures', label: w.procedures },
      { id: 'ci', label: w.ci, hint: w.ciHint },
      { id: 'read', label: w.read, hint: w.readHint, sortable: true },
    ];
  });

  protected readonly rows = computed((): TableRow[] =>
    this.projects().map((p) => {
      const problems = notGreen(p, this.now());
      const numbers: Record<string, number> =
        'unread' in p
          ? {}
          : {
              rules: p.rules.length,
              open: p.counts.open + p.counts.none,
              check: p.counts.check,
              judgement: p.counts.judgement,
              text: p.counts.text,
            };
      const cell = (id: string) => (id in numbers ? String(numbers[id]) : '–');
      return {
        id: p.repo,
        expandable: true,
        cells: {
          project: this.name(p.repo),
          state: this.stateCell(p),
          rules: cell('rules'),
          open: cell('open'),
          check: cell('check'),
          judgement: cell('judgement'),
          text: cell('text'),
          procedures: this.procedures(p),
          ci: this.ciCell(p),
          read: ageCell(p.readAt, this.now(), this.language.lang(), this.w()),
        },
        sort: { ...numbers, state: problems.length, read: p.readAt ? Date.parse(p.readAt) : 0 },
      };
    }),
  );

  private stateCell(p: ProjectRules): TableCell {
    const w = this.w();
    const problems = notGreen(p, this.now());
    if (!problems.length) return { kind: 'text', label: w.green, icon: 'check', tone: 'ok' };
    const open = 'unread' in p ? 0 : openRules(p);
    return {
      kind: 'text',
      label: problems
        .map((x) => w.problems[x].replace('{n}', String(x === 'found' ? (p.keeper?.findings.length ?? 0) : open)))
        .join(' · '),
      icon: 'warning',
      tone: problems.some((x) => x === 'open' || x === 'ci-red') ? 'danger' : 'warn',
    };
  }

  private procedures(p: ProjectRules): string {
    if ('unread' in p) return '–';
    const c = p.procedures;
    if (!c) return this.w().proceduresNone;
    return proceduresText(this.w(), c);
  }

  private ciCell({ ci }: ProjectRules): TableCell {
    const w = this.w();
    if (!ci || (ci.state !== 'fine' && ci.state !== 'overdue')) return w.ciUnknown;
    const word = ci.state === 'fine' ? w.ciGreen : w.ciRed;
    const label = ci.last ? `${word}, ${formatDate(ci.last, this.language.lang()).short}` : word;
    return ci.evidence?.startsWith('https://github.com/')
      ? { kind: 'link', label, href: ci.evidence, external: true }
      : label;
  }

  protected readAt(p: Extract<ProjectRules, { commit: string }>): string {
    return this.w()
      .readAt.replace('{commit}', p.commit.slice(0, 7))
      .replace('{time}', p.readAt ? formatDate(p.readAt, this.language.lang()).full : this.w().noTime);
  }

  protected readonly ruleColumns = computed((): TableColumn[] => {
    const w = this.w();
    return [
      { id: 'rule', label: w.rule, wrap: true },
      { id: 'kind', label: w.kind, sortable: true },
      { id: 'behind', label: w.behind, sortable: true },
      { id: 'page', label: w.page, sortable: true, muted: true },
    ];
  });

  protected readonly findingColumns = computed((): TableColumn[] => {
    const w = this.w();
    return [
      { id: 'what', label: w.finding, wrap: true },
      { id: 'since', label: w.since, sortable: true },
    ];
  });

  /** The keeper's findings of a project, oldest first as the keeper keeps them. */
  protected findingRows(p: ProjectRules): TableRow[] {
    return (p.keeper?.findings ?? []).map((f, i) => ({
      id: String(i),
      cells: {
        what: plainFinding(f.what, this.language.lang()),
        since: formatDate(f.since, this.language.lang()).short,
      },
      sort: { since: Date.parse(f.since) },
    }));
  }

  /** What the keeper did not read of a project, by what each look says; empty when it read all. */
  protected keeperUnread({ keeper }: ProjectRules): string {
    if (keeper === undefined || keeper?.unread.length === 0) return '';
    const what = DUTIES.filter((d) => keeper?.unread.includes(d.id as FindingKind));
    return keeper
      ? `${this.w().keeperUnread} ${what.map((d) => d.what[this.language.lang()]).join('; ')}.`
      : this.w().keeperNone;
  }

  /** What is open first, then the checks, the judged and the facts, each as the pages order them. */
  protected ruleRows(p: Extract<ProjectRules, { commit: string }>): TableRow[] {
    return BEHIND.flatMap((by) => p.rules.filter((r) => r.by === by)).map((r) => ({
      id: r.id,
      cells: { rule: plainRule(r.rule), kind: this.w().kinds[r.by], behind: behindCell(r.behind), page: r.file },
    }));
  }
}
