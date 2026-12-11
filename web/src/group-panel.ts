import { Component, computed, inject, input, output } from '@angular/core';
import { BxGroupPanel, type StepCardItem } from '@voidbrain/bricks/components';
import { formatDate } from '../../src/dates.ts';
import type { StepGroup } from '../../src/step-groups.ts';
import type { WorkingMarker } from '../../src/working-marker.ts';
import { refName, repoMark, type RepoName } from '../../src/workshop-cards.ts';
import { Language } from './language.ts';
import { workingShort } from './working-words.ts';

/**
 * F-181-T10: the one group panel, drawn by 🧱 Bricks bx-group-panel: a river batch, an owner session or a night run
 * (src/step-groups.ts) with its kind, start and length, then one row per step with its project, ID, title, hours and
 * what runs on it (F-164-T05). The river and the Timeline's calendar both open it; a row opens the task panel.
 */
@Component({
  selector: 'nerv-group-panel',
  imports: [BxGroupPanel],
  template: `
    <bx-group-panel
      class="gp-panel"
      data-testid="group-panel"
      [attr.data-group]="group().id"
      [kind]="kind()"
      [heading]="heading()"
      [meta]="meta()"
      [steps]="steps()"
      [labels]="{ close: closeLabel() ?? t().gpClose }"
      (stepOpen)="open($event)"
      (closed)="closed.emit()"
    />
  `,
  styles: `
    /* A grid row of minmax(0, 1fr) keeps the panel within the host's max-block-size, so its steps scroll inside. */
    :host {
      display: grid;
      grid-template-rows: minmax(0, 1fr);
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
    /* Reaching the end of the steps never scrolls the page. */
    .gp-panel ::ng-deep .bx-gp-steps {
      overscroll-behavior: contain;
    }
    /* A long meta (what runs on the step) shrinks with an ellipsis instead of squeezing the title to nothing and
       running past the row on a phone (a Bricks row-card bug, named on the class). */
    .gp-panel ::ng-deep .bx-sc-meta-text {
      min-inline-size: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
  `,
})
export class GroupPanel {
  // 🧱 Bricks:B-034: the styles shrink a long row meta with an ellipsis until Bricks fixes its row card (F-181-T22).
  readonly group = input.required<StepGroup>();
  readonly repos = input<readonly RepoName[]>([]);
  /** What runs on each step, from evidence only (F-164-T05). */
  readonly working = input<ReadonlyMap<string, WorkingMarker>>(new Map());
  /** The step of a running batch an agent's job or claim runs (F-181-T07), else null. */
  readonly active = input<string | null>(null);
  /** The close button's word when it goes back rather than closes (F-181-T13: Back to the plan). */
  readonly closeLabel = input<string | null>(null);
  readonly stepOpen = output<string>();
  readonly closed = output<void>();

  private readonly lang = inject(Language);
  protected readonly t = this.lang.t;
  private readonly language = computed(() => (this.lang.lang() === 'it' ? 'it' : 'en'));
  private when(ms: number): string {
    const d = formatDate(new Date(ms).toISOString(), this.language());
    return `${d.short} ${d.time}`;
  }

  protected readonly kind = computed(() => {
    const t = this.t();
    const k = this.group().kind;
    return k === 'batch' ? t.gpBatch : k === 'session' ? t.gpSession : t.gpNight;
  });
  protected readonly heading = computed(() => {
    const g = this.group();
    return g.kind === 'batch' ? `Q${g.queue}·${g.round}` : this.when(g.start);
  });
  protected readonly meta = computed(() => {
    const t = this.t();
    const g = this.group();
    const n = g.steps.length;
    if (g.kind === 'batch') {
      const parts = [
        t.rvQueue.replace('{n}', String(g.queue)),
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
      if (s.waiting) meta.push(t.rvWaiting);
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

  /** The row's shown ID back to the step's own ID. */
  protected open(shown: string): void {
    const s = this.group().steps.find((x) => refName(this.repos(), x.id) === shown);
    if (s) this.stepOpen.emit(s.id);
  }
}
