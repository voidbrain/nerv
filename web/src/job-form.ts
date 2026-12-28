import { Component, computed, inject, input, signal } from '@angular/core';
import { Router } from '@angular/router';
import {
  BxButton,
  BxDialog,
  BxFormField,
  BxInput,
  BxSelect,
  BxTabs,
  type SelectOption,
} from '@voidbrain/bricks/components';
import { paidBy } from '../../src/job-panel.ts';
import { RUNNERS, runnerAgent, runnerModels, type Runner } from '../../src/queue-runs.ts';
import { projectName } from '../../src/running-agents.ts';
import { nearlyUsed } from '../../src/provider-allowance.ts';
import { holdingWindow, isMonth, limitLength } from '../../src/window-hold.ts';
import type { UsageProvider, UsageView } from '../../src/usage-allowance.ts';
import type { JobAsk } from '../../src/job-press.ts';
import { JobPresser } from './job-press.ts';
import { Language } from './language.ts';
import { Session } from './session.ts';

type ReadyUsage = Extract<UsageView, { state: 'ready' }>;

/**
 * F-216-T11: New job on the list of coding jobs: a project, an agent and its model, and a backlog step or a task in
 * words. Start is the owner's own yes: the job starts at once, within its limits, and its page opens.
 */
@Component({
  selector: 'nerv-job-form',
  imports: [BxButton, BxDialog, BxFormField, BxInput, BxSelect, BxTabs],
  template: `
    <bx-button size="sm" variant="primary" data-testid="jf-open" (pressed)="show()">{{ t().jfOpen }}</bx-button>
    @if (open()) {
      <bx-dialog [open]="true" [heading]="t().jfOpen" (closed)="open.set(false)">
        <form (submit)="$event.preventDefault(); start()">
          <bx-form-field [label]="t().jlProject">
            <bx-select data-testid="jf-project" [options]="projectOptions()" [(value)]="project" />
          </bx-form-field>
          <div class="pair">
            <bx-form-field [label]="t().jlAgent">
              <bx-select data-testid="jf-agent" [options]="agents" [value]="agent()" (valueChange)="pickAgent($event)" />
            </bx-form-field>
            <bx-form-field [label]="t().qfModel">
              <bx-select data-testid="jf-model" [options]="models()" [(value)]="model" />
            </bx-form-field>
          </div>
          <p class="note" data-testid="jf-paid">{{ paid() }}</p>
          <bx-tabs [tablistOnly]="true" [label]="t().jfWhat" [tabs]="kinds()" [(selected)]="kind" />
          @if (kind() === 'step') {
            <bx-form-field [label]="t().jfStep" [hint]="t().jfStepHint">
              <bx-input data-testid="jf-step" placeholder="F-…-T…" [(value)]="step" />
            </bx-form-field>
          } @else {
            <bx-form-field [label]="t().jfTask" [hint]="t().jfTaskHint">
              <textarea data-testid="jf-task" rows="5" [value]="task()" (input)="task.set($any($event.target).value)"></textarea>
            </bx-form-field>
          }
          @if (nearly(); as used) {
            <p class="note" data-testid="jf-window">{{ used }}</p>
          }
          @if (note()) {
            <p class="note" role="status" data-testid="jf-note">{{ note() }}</p>
          }
          <div class="actions">
            <bx-button size="sm" variant="secondary" (pressed)="open.set(false)">{{ t().jfCancel }}</bx-button>
            <bx-button size="sm" variant="primary" type="submit" data-testid="jf-send" [disabled]="busy() || !ask()">{{ t().jfSend }}</bx-button>
          </div>
        </form>
      </bx-dialog>
    }
  `,
  styles: `
    :host {
      --bx-form-field-gap: 8px;
    }
    form {
      display: grid;
      gap: 16px;
      font-size: 14px;
    }
    /* The page's own forms give labels a margin; here the grid does. */
    form ::ng-deep .bx-form-field-label {
      margin: 0;
    }
    .pair {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 12px;
    }
    .note {
      margin: 0;
      font-size: 12px;
      color: var(--muted);
    }
    .actions {
      display: flex;
      justify-content: flex-end;
      gap: 8px;
    }
    textarea {
      box-sizing: border-box;
      width: 100%;
      padding: 8px 12px;
      background: var(--panel2);
      color: var(--text);
      border: 1px solid var(--border);
      border-radius: 8px;
      font: inherit;
    }
    textarea:focus-visible {
      outline: 3px solid var(--accent);
      outline-offset: 2px;
    }
  `,
})
export class JobForm {
  readonly projects = input<readonly string[]>([]);
  readonly icons = input<ReadonlyMap<string, string>>(new Map());
  private readonly language = inject(Language);
  private readonly session = inject(Session);
  private readonly router = inject(Router);
  private readonly presser = new JobPresser();
  protected readonly t = this.language.t;
  protected readonly busy = signal(false);
  protected readonly note = signal('');
  protected readonly open = signal(false);
  protected readonly project = signal('');
  protected readonly agent = signal<Runner>('claude');
  protected readonly model = signal('default');
  protected readonly kind = signal('step');
  protected readonly step = signal('');
  protected readonly task = signal('');

  protected readonly agents: SelectOption[] = RUNNERS.filter((r) => runnerAgent(r)).map((r) => ({
    value: r,
    label: r,
  }));
  protected readonly projectOptions = computed<SelectOption[]>(() => [
    { value: '', label: this.t().jfChoose },
    ...this.projects().map((p) => ({
      value: p,
      label: [this.icons().get(p), projectName(p)].filter(Boolean).join(' '),
    })),
  ]);
  protected readonly models = computed<SelectOption[]>(() =>
    runnerModels(this.agent()).map((m) => ({ value: m, label: m === 'default' ? this.t().qfDefault : m })),
  );
  protected readonly kinds = computed(() => [
    { id: 'step', label: this.t().jfKindStep },
    { id: 'task', label: this.t().jfKindTask },
  ]);
  protected readonly paid = computed(() => {
    const t = this.t();
    const how = this.agent() === 'claude-sdk' ? 'credit' : paidBy({ agent: runnerAgent(this.agent())! });
    return how === 'credit' ? t.jfPaidCredit : how === 'local' ? t.jfPaidLocal : t.jfPaidSubscription;
  });

  private readonly usage = signal<readonly UsageProvider[]>([]);
  /** The agent's five-hour window is nearly used: said, never a stop (owner's own press). */
  protected readonly nearly = computed(() => {
    const agent = runnerAgent(this.agent())!;
    const used = nearlyUsed(agent, this.usage(), Date.now());
    const name = agent.charAt(0).toUpperCase() + agent.slice(1);
    if (used === null) return '';
    const window = holdingWindow(this.usage().find((p) => p.provider === agent)!.windows)!;
    const length = limitLength(isMonth(window) ? { month: true } : undefined, this.language.lang());
    return this.t().jfWindow.replace('{a}', name).replace('{w}', length).replace('{n}', String(used));
  });

  /** What Start sends, once the form says it all. */
  protected readonly ask = computed<JobAsk | undefined>(() => {
    const [stepId, task] = [this.step().trim(), this.task().trim()];
    const repoId = this.project();
    if (!repoId || !(this.kind() === 'step' ? stepId : task)) return undefined;
    const start = {
      repoId,
      agent: runnerAgent(this.agent())!,
      ...(this.model() === 'default' ? {} : { model: this.model() }),
    };
    return { start: this.kind() === 'step' ? { ...start, stepId } : { ...start, task } };
  });

  protected show(): void {
    this.note.set('');
    this.open.set(true);
    // With no reading the form says nothing about it.
    void this.session.request('usage').then(
      (view) => this.usage.set((view as UsageView).state === 'ready' ? (view as ReadyUsage).providers : []),
      () => this.usage.set([]),
    );
  }

  protected async start(): Promise<void> {
    const ask = this.ask();
    if (!ask || this.busy()) return;
    this.busy.set(true);
    this.note.set(this.t().jgStarting);
    const done = await this.presser.send(this.session, ask, this.language.lang());
    this.busy.set(false);
    if ('why' in done) {
      this.note.set(`${this.t().jgNotStarted} ${done.why}`);
      return;
    }
    this.open.set(false);
    void this.router.navigate(['/coding/jobs', done.started]);
  }

  protected pickAgent(agent: string): void {
    this.agent.set(agent as Runner);
    this.model.set(runnerModels(agent as Runner)[0] ?? 'default');
  }
}
