import { queueName } from '../../src/queue-runs.ts';
import { Component, computed, inject, input, output, viewChild, type TemplateRef } from '@angular/core';
import {
  BxCopyBlock,
  BxDisclosure,
  BxGroupPanel,
  type GroupPanelItemAction,
  type MenuItem,
  type StepCardItem,
} from '@voidbrain/bricks/components';
import type { CodingJobSummary } from '../../src/coding-job-output.ts';
import { formatDate } from '../../src/dates.ts';
import type { WorkGraphNode } from '../../src/live-index.ts';
import { parkedPrerequisite } from '../../src/queues.ts';
import { positionsAfterPark, positionsAfterQueue } from '../../src/workshop-positions.ts';
import { PositionsDraft } from './positions-draft.ts';
import type { StepGroup } from '../../src/step-groups.ts';
import type { WorkingMarker } from '../../src/working-marker.ts';
import { refName, repoMark, type RepoName } from '../../src/workshop-cards.ts';
import { Language } from './language.ts';
import { StepJob } from './step-job.ts';
import { workingShort } from './working-words.ts';

/**
 * F-181-T10: the one group panel, drawn by 🧱 Bricks bx-group-panel: a river batch, an owner session or a night run
 * (src/step-groups.ts) with its kind, start and length, then one row per step with its project, ID, title, hours and
 * what runs on it (F-164-T05). The river and the Timeline's calendar both open it; a row opens the task panel.
 */
@Component({
  selector: 'nerv-group-panel',
  imports: [BxCopyBlock, BxDisclosure, BxGroupPanel, StepJob],
  template: `
    <bx-group-panel
      class="gp-panel"
      data-testid="group-panel"
      [attr.data-group]="group().id"
      [kind]="kind()"
      [heading]="heading()"
      [meta]="meta()"
      [steps]="steps()"
      [actions]="actions()"
      [labels]="{ close: t().gpClose, itemActions: t().gpItemActions }"
      [itemActions]="itemActions()"
      [rowContent]="rowContent()"
      (stepOpen)="open($event)"
      (itemAction)="onItemAction($event)"
      (action)="closed.emit()"
      (closed)="closed.emit()"
    />
    <ng-template #stepJob let-step>
      @if (shownJobs().get(step.id); as job) {
        <nerv-step-job [job]="job" [step]="step.id" />
      }
    </ng-template>
    @for (p of pasteSteps(); track p.id) {
      <!-- An owner step's text to paste stays with its step: one code block per text, with a copy button. -->
      <bx-disclosure class="gp-paste" data-testid="gp-paste" [summary]="p.shown + ' · ' + p.title + ' · ' + t().agPaste">
        @for (text of p.paste; track text) {
          <bx-copy-block [text]="text" [copyLabel]="t().pasteCopy" [copiedLabel]="t().pasteCopied" />
        }
      </bx-disclosure>
    }
  `,
  styles: `
    /* A grid row of minmax(0, 1fr) keeps the panel within the host's max-block-size, so its steps scroll inside. */
    :host {
      display: grid;
      grid-template-rows: minmax(0, 1fr) auto;
      min-block-size: 0;
      /* bx-group-panel reads the Bricks tokens: map them to the workspace's, as the river does. */
      --bx-text: var(--text);
      --bx-text-muted: var(--muted);
      --bx-border: var(--border);
      --bx-control-border: var(--border);
      --bx-surface: var(--panel);
      --bx-surface-raised: var(--panel2);
      --bx-surface-sunken: var(--bg);
      --bx-accent: var(--accent);
      --bx-on-accent: var(--brand-fg);
      --bx-ok: var(--ok);
      --bx-warn: var(--warn);
      --bx-danger: var(--danger);
    }
    .gp-panel {
      min-block-size: 0;
    }
    .gp-paste {
      min-inline-size: 0;
      margin-block-start: var(--bx-space-2);
      font-size: var(--bx-font-size-sm);
    }
    .gp-paste bx-copy-block {
      margin-block-start: var(--bx-space-1);
    }
    /* Reaching the end of the steps never scrolls the page. */
    .gp-panel ::ng-deep .bx-gp-steps {
      overscroll-behavior: contain;
    }
  `,
})
export class GroupPanel {
  readonly group = input.required<StepGroup>();
  readonly repos = input<readonly RepoName[]>([]);
  /** What runs on each step, from evidence only (F-164-T05). */
  readonly working = input<ReadonlyMap<string, WorkingMarker>>(new Map());
  /** The step of a running batch an agent's job or claim runs (F-181-T07), else null. */
  readonly active = input<string | null>(null);
  /** B-325: a Back button's word when the panel returns to something (F-181-T13: Back to the plan); the X closes. */
  readonly backLabel = input<string | null>(null);
  /** F-185-T18: the work graph, so a step that waits on a parked step says so. */
  readonly nodes = input<readonly WorkGraphNode[]>([]);
  /** F-207-T01: each owner step's text to paste, by step ID; a step with some shows it in its own "To paste" section. */
  readonly paste = input<ReadonlyMap<string, readonly string[]>>(new Map());
  /** F-216-T05: the job that runs a step, by step ID: its ticks stand on the step's row and open it. */
  readonly jobs = input<ReadonlyMap<string, CodingJobSummary>>(new Map());
  readonly stepOpen = output<string>();
  readonly closed = output<void>();

  private readonly positionsDraft = inject(PositionsDraft);
  private readonly lang = inject(Language);

  constructor() {
    // Parked and the queues live in the order file: read the positions once, as a card's menu does.
    void this.positionsDraft.ready();
  }

  /**
   * F-185-T18: each open step of a batch has Move to queue N and Park, the card menu's choices
   * (src/workshop-positions.ts), by the step's shown ID.
   */
  protected readonly itemActions = computed<Record<string, MenuItem[]>>(() => {
    const g = this.group();
    if (g.kind !== 'batch') return {};
    const t = this.t();
    const { queues = [] } = this.positionsDraft.positions();
    const out: Record<string, MenuItem[]> = {};
    for (const s of g.steps) {
      if (s.done) continue;
      out[refName(this.repos(), s.id)] = [
        ...queues.flatMap((q, i) =>
          q.includes(s.id) ? [] : [{ value: `queue:${i}`, label: t.wgMenuQueueMove.replace('{n}', queueName(i + 1)) }],
        ),
        { value: `queue:${queues.length}`, label: t.wgMenuQueueNew },
        { value: 'park', label: t.wgMenuPark },
      ];
    }
    return out;
  });

  protected async onItemAction(e: GroupPanelItemAction): Promise<void> {
    const s = this.group().steps.find((x) => refName(this.repos(), x.id) === e.stepId);
    if (!s || !(await this.positionsDraft.ready())) return;
    const positions = this.positionsDraft.positions();
    await this.positionsDraft.save({
      positions: e.action.startsWith('queue:')
        ? positionsAfterQueue(positions, s.id, Number(e.action.slice(6)))
        : positionsAfterPark(positions, s.id, true),
    });
  }
  protected readonly t = this.lang.t;
  private readonly language = computed(() => (this.lang.lang() === 'it' ? 'it' : 'en'));
  private when(ms: number): string {
    const d = formatDate(new Date(ms).toISOString(), this.language());
    return `${d.short} ${d.time}`;
  }

  protected readonly actions = computed(() => {
    const back = this.backLabel();
    return back === null ? [] : [{ id: 'back', label: '← ' + back }];
  });
  protected readonly kind = computed(() => {
    const t = this.t();
    const k = this.group().kind;
    return k === 'batch' ? t.gpBatch : k === 'session' ? t.gpSession : t.gpNight;
  });
  protected readonly heading = computed(() => {
    const g = this.group();
    return g.kind === 'batch' ? `${queueName(g.queue)}·${g.number}` : this.when(g.start);
  });
  protected readonly meta = computed(() => {
    const t = this.t();
    const g = this.group();
    const n = g.steps.length;
    if (g.kind === 'batch') {
      const parts = [
        t.rvQueue.replace('{n}', queueName(g.queue)),
        t.rvSteps.replace('{n}', String(n)),
        t.rvDoneOf.replace('{n}', String(g.done)).replace('{total}', String(n)),
        `${g.hoursLeft} ${t.rvHoursLeft}`,
      ];
      // B-330: a running batch says since when it runs, never a forecast date.
      if (g.since !== null) parts.push(`${t.rvSince} ${this.when(g.since)}`);
      else if (g.start !== null) parts.push(`${t.rvFrom} ${this.when(g.start)}`);
      return parts;
    }
    const length = g.kind === 'session' ? t.gpMinutes.replace('{n}', String(g.minutes)) : `${g.hours} h`;
    const state = g.kind === 'session' ? [g.kept ? t.gpKept : t.gpProposed] : [];
    return [...state, length, t.rvSteps.replace('{n}', String(n))];
  });
  protected readonly steps = computed<StepCardItem[]>(() => {
    const t = this.t();
    const lang = this.lang.lang();
    const byId = new Map(this.nodes().map((n) => [n.id, n]));
    const parked = new Set(this.positionsDraft.positions().parked ?? []);
    return this.group().steps.map((s) => {
      const repoId = s.id.slice(0, s.id.indexOf(':'));
      // Only a project's own icon is drawn as its mark: its name already leads the ID, and a name drawn as the mark
      // runs into the ID in the row's read text (axe label-content-name-mismatch, 🧱 Bricks:B-033).
      const icon = this.repos().find((r) => r.id === repoId)?.emoji ?? undefined;
      const w = this.working().get(s.id);
      const active = s.id === this.active();
      const meta = [s.done ? t.rvStepDone : s.hours === null ? '—' : s.hours + ' h'];
      if (s.next && !active) meta.push(t.rvNext);
      if (s.verify) meta.push(t.rvVerify);
      const node = byId.get(s.id);
      const onParked = s.done || !node ? undefined : parkedPrerequisite(node, byId, parked);
      if (onParked) meta.push(t.wgWaitsOnParked.replace('{on}', refName(this.repos(), onParked)));
      else if (s.waiting) meta.push(t.rvWaiting);
      if (active) meta.push('▶ ' + t.rvActive);
      if (w) meta.push(workingShort(w, t, lang));
      return {
        // B-295: the row shows its ID with the project's name ("Coordinator:B-020-T01"); open() maps it back.
        id: refName(this.repos(), s.id),
        title: s.title,
        projectMark: icon,
        projectLabel: repoMark(this.repos(), repoId).name,
        meta: meta.join(' · '),
        tone: active ? 'accent' : undefined,
      };
    });
  });

  /** By the ID that the row shows. */
  protected readonly shownJobs = computed(
    () =>
      new Map(
        this.group().steps.flatMap((s) => {
          const job = this.jobs().get(s.id);
          return job ? [[refName(this.repos(), s.id), job] as const] : [];
        }),
      ),
  );
  private readonly stepJob = viewChild<TemplateRef<{ $implicit: StepCardItem }>>('stepJob');
  protected readonly rowContent = computed(() => {
    const content = this.stepJob();
    return content ? Object.fromEntries([...this.shownJobs().keys()].map((id) => [id, content])) : {};
  });

  protected readonly pasteSteps = computed(() =>
    this.group().steps.flatMap((s) => {
      const paste = this.paste().get(s.id) ?? [];
      return paste.length ? [{ id: s.id, shown: refName(this.repos(), s.id), title: s.title, paste }] : [];
    }),
  );

  /** The row's shown ID back to the step's own ID. */
  protected open(shown: string): void {
    const s = this.group().steps.find((x) => refName(this.repos(), x.id) === shown);
    if (s) this.stepOpen.emit(s.id);
  }
}
