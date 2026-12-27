import { Component, computed, DestroyRef, inject, signal } from '@angular/core';
import { BxButton, BxDialog, BxDisclosure } from '@voidbrain/bricks/components';
import {
  baseUpdateQuestion,
  degradedBanner,
  detailSections,
  diagnostics,
  doctorChatLine,
  doctorRunView,
  healthRows,
  lastAttempt,
  updaterView,
  type BaseUpdateQuestion,
  type DoctorRun,
} from '../../src/health-view.ts';
import { healthGlance, onlyTheUpdate } from '../../src/dashboard-view.ts';
import { BaseSwitch } from './base-switch.ts';
import { Language } from './language.ts';
import { RequestError, Session } from './session.ts';
import { Panel } from './ui.ts';

const POLL_MS = 30_000;
const RESTART_WAIT_MS = 16 * 60_000;

/**
 * F-130-T02: the Health section on /full, moved from the old dashboard: Run doctor with its result and chat line, the
 * Health rows (GET /api/doctor, /api/update), the degraded banner, the diagnostics (GET /api/health/metrics), Update this
 * base (F-163-T03: asked first, then POST /api/update/apply) with the updater's status (GET /api/update/status, POST …/dismiss) and the last automatic
 * attempt (GET /api/update/policy). The words and states come from src/health-view.ts, shared with its tests.
 */
@Component({
  selector: 'nerv-health-panel',
  imports: [BxButton, BxDialog, BxDisclosure, Panel],
  template: `
    <nerv-panel [heading]="t().hlTitle" headingId="dash-health" id="health">
      <button panel-meta type="button" class="open" data-testid="hl-run-doctor" [disabled]="running()" (click)="runDoctor()">
        {{ t().hlRunDoctor }}
      </button>
      <div role="status" aria-live="polite" data-testid="hl-run">
        @if (running()) {
          <p class="meta">{{ t().hlRunning }}</p>
        } @else if (runView(); as r) {
          <div class="run" [class]="r.tone">
            <p class="run-head"><strong>{{ r.title }}</strong> <span class="meta">{{ r.time }}</span></p>
            @if (r.problems.length) {
              <ul>
                @for (p of r.problems; track $index) {
                  <li>{{ p }}</li>
                }
              </ul>
            }
            @for (l of r.lines; track $index) {
              <p class="meta">{{ l }}</p>
            }
          </div>
          <p class="meta" data-testid="hl-chat-line">{{ chatLine() }}</p>
        }
      </div>
      @if (!doctor()) {
        <p class="meta">{{ t().hlWaiting }}</p>
      } @else {
        @if (banner(); as b) {
          <div class="warn degraded" data-testid="hl-degraded">
            {{ b.title }}
            <ul>
              @for (r of b.reasons; track $index) {
                <li>{{ r }}</li>
              }
            </ul>
            <p class="meta" data-testid="hl-degraded-hint">{{ b.hint }}</p>
          </div>
        }
        <dl class="rows" data-testid="hl-rows">
          @for (r of rows(); track r.key) {
            <div class="row" [attr.data-row]="r.key">
              <dt>{{ r.label }}</dt>
              <dd>
                <span [class]="r.tone">{{ mark(r.tone) }} {{ r.text }}</span>
                @if (r.hint) {
                  <span class="hint">{{ r.hint }}</span>
                }
                @if (r.key === 'update' && question(); as q) {
                  <button type="button" class="open" data-testid="hl-apply" [disabled]="applying()" (click)="asked.set(q)">
                    {{ applying() ? t().hlUpdating : t().hlUpdateBase }}
                  </button>
                }
              </dd>
            </div>
          }
        </dl>
        @if (updater(); as u) {
          <div class="update-status" [class]="u.tone" data-testid="hl-updater">
            <p class="run-head">
              <strong>{{ u.title }}</strong>
              <span class="meta">{{ u.time }}</span>
              @if (u.dismissible) {
                <button type="button" class="open" data-testid="hl-dismiss" (click)="dismiss()">{{ t().hlDismiss }}</button>
              }
            </p>
            @for (r of u.reasons; track $index) {
              <p>{{ r }}</p>
            }
            @if (u.recovery.length) {
              <ol>
                @for (r of u.recovery; track $index) {
                  <li>{{ r }}</li>
                }
              </ol>
            }
          </div>
        }
        <div class="diag" role="group" aria-labelledby="hl-diag-title">
          <p class="meta" id="hl-diag-title">{{ t().hlDiagnostics }}</p>
          @for (c of diag().cards; track c.id; let i = $index) {
            <section class="diag-card" [attr.aria-labelledby]="'hl-diag-' + i" [attr.data-card]="c.id">
              <h3 [id]="'hl-diag-' + i">{{ c.title }}</h3>
              @if (c.empty) {
                <p class="meta">· {{ c.empty }}</p>
              } @else {
                <dl>
                  @for (p of c.pairs; track p.label) {
                    <div>
                      <dt>{{ p.label }}</dt>
                      <dd [class]="p.tone ?? ''">{{ p.text }}</dd>
                    </div>
                  }
                </dl>
              }
            </section>
          }
        </div>
        @for (w of diag().warnings; track w.key) {
          <p class="warn" [attr.data-health-warning]="w.key"><span aria-hidden="true">▲</span> {{ w.message }}</p>
        }
        @if (attempt(); as a) {
          <p [class]="a.tone" data-testid="hl-last-attempt">{{ a.text }}</p>
        }
        <bx-disclosure class="details" data-testid="hl-details" [summary]="t().hlAllDetails">
          @for (s of details(); track s.id) {
            <section class="detail" [attr.data-detail]="s.id">
              <h3>{{ s.title }}</h3>
              <pre>{{ s.text }}</pre>
            </section>
          }
        </bx-disclosure>
      }
    </nerv-panel>
    <bx-dialog [dismissible]="true" [open]="!!asked()" [heading]="asked()?.heading ?? ''" (closed)="asked.set(null)">
      <p>{{ asked()?.text }}</p>
      <div class="actions" bx-dialog-actions>
        <bx-button data-testid="hl-update-cancel" (pressed)="asked.set(null)">{{ t().hlUpdateCancel }}</bx-button>
        <bx-button variant="primary" data-testid="hl-update-yes" (pressed)="confirm()">{{ asked()?.yes }}</bx-button>
      </div>
    </bx-dialog>
  `,
  styles: `
    :host {
      display: block;
      font-size: 0.85rem;
    }
    /* The Bricks dialog and its buttons read the Bricks tokens: map them to the workspace's. */
    bx-dialog {
      --bx-text: var(--text);
      --bx-text-muted: var(--muted);
      --bx-border: var(--border);
      --bx-accent: var(--accent);
      --bx-on-accent: var(--brand-fg);
      --bx-surface: var(--panel);
      --bx-surface-raised: var(--panel);
      --bx-control-border: var(--border);
      --bx-dialog-bg: var(--panel);
      --bx-dialog-fg: var(--text);
      --bx-dialog-border: var(--border);
    }
    .actions {
      display: flex;
      flex-wrap: wrap;
      gap: var(--bx-space-2);
    }
    .ok {
      color: var(--ok);
    }
    .warn {
      color: var(--warn);
    }
    .danger {
      color: var(--danger);
    }
    .muted,
    .meta {
      color: var(--muted);
    }
    p {
      margin: 2px 0;
    }
    ul,
    ol {
      margin: 2px 0 0 16px;
      padding: 0;
    }
    .open {
      background: var(--panel2);
      color: var(--text);
      border: 1px solid var(--border);
      border-radius: 4px;
      padding: 2px 8px;
      cursor: pointer;
    }
    .open:hover,
    .open:focus-visible {
      border-color: var(--accent);
    }
    .run,
    .update-status {
      margin: 6px 0;
    }
    .update-status {
      font-weight: 600;
      border: 1px solid currentColor;
      border-radius: 4px;
      padding: 4px 8px;
    }
    .run-head {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      align-items: baseline;
    }
    .degraded {
      margin-bottom: 4px;
    }
    .rows {
      margin: 6px 0;
    }
    .row {
      display: flex;
      justify-content: space-between;
      gap: 12px;
      padding: 2px 0;
      border-bottom: 1px solid var(--border);
    }
    .row dt {
      white-space: nowrap;
    }
    .row dd {
      margin: 0;
      text-align: end;
      min-width: 0;
      overflow-wrap: anywhere;
      display: flex;
      gap: 6px;
      justify-content: flex-end;
      flex-wrap: wrap;
    }
    .hint {
      flex-basis: 100%;
      color: var(--muted);
    }
    .diag {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: 4px;
      margin-top: 8px;
    }
    @media (min-width: 720px) {
      .diag {
        grid-template-columns: repeat(2, minmax(0, 1fr));
      }
      #hl-diag-title {
        grid-column: 1 / -1;
      }
    }
    .diag-card {
      border: 1px solid var(--border);
      border-radius: 4px;
      padding: 3px 6px;
      font-size: 11px;
      min-width: 0;
    }
    .diag-card h3 {
      font-size: 11px;
      margin: 0 0 2px;
    }
    .diag-card dl {
      margin: 0;
    }
    .diag-card dl div {
      display: flex;
      gap: 4px;
    }
    .diag-card dt::after {
      content: ':';
    }
    .diag-card dd {
      margin: 0;
      overflow-wrap: anywhere;
    }
    .details {
      display: block;
      --bx-disclosure-fg: var(--text);
      margin-top: 8px;
    }
    .detail h3 {
      font-size: 11px;
      margin: 6px 0 2px;
    }
    .detail pre {
      margin: 0;
      padding: 3px 6px;
      border: 1px solid var(--border);
      border-radius: 4px;
      font-size: 11px;
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }
  `,
})
export class HealthPanel {
  private readonly session = inject(Session);
  private readonly language = inject(Language);
  private readonly bases = inject(BaseSwitch);
  protected readonly t = this.language.t;

  protected readonly doctor = signal<unknown>(null);
  protected readonly update = signal<unknown>(null);
  protected readonly metrics = signal<unknown>(null);
  protected readonly policy = signal<unknown>(null);
  protected readonly updaterStatus = signal<unknown>(null);
  protected readonly run = signal<DoctorRun | null>(null);
  protected readonly running = signal(false);
  protected readonly applying = signal(false);

  private readonly lang = computed(() => this.language.lang());
  protected readonly rows = computed(() => healthRows(this.doctor(), this.update(), this.lang()));
  protected readonly banner = computed(() => degradedBanner(this.doctor(), this.lang()));
  protected readonly details = computed(() => detailSections(this.doctor(), this.lang()));
  protected readonly diag = computed(() => diagnostics(this.metrics(), this.lang()));
  protected readonly updater = computed(() => updaterView(this.updaterStatus(), this.lang()));
  protected readonly attempt = computed(() => lastAttempt(this.policy(), this.lang()));
  protected readonly runView = computed(() => {
    const r = this.run();
    return r ? doctorRunView(r, this.lang()) : null;
  });
  protected readonly chatLine = computed(() => {
    const r = this.run();
    return r ? doctorChatLine(r, this.lang()) : '';
  });
  /** F-163-T03: what is asked before this base, the one that serves the page, is updated; null: nothing to update to. */
  protected readonly question = computed(() => {
    const update = this.update() ?? (this.doctor() as { update?: unknown } | null)?.update;
    const base = this.bases.listed().find((b) => b.state === 'here')?.baseId;
    return baseUpdateQuestion(update, base, this.lang());
  });
  /** The question on screen, kept as it was asked: a later read never changes what the owner confirms. */
  protected readonly asked = signal<BaseUpdateQuestion | null>(null);

  constructor() {
    void this.load();
    const timer = setInterval(() => void this.load(), POLL_MS);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }

  protected mark(tone: string): string {
    return tone === 'ok' ? '✓' : tone === 'muted' ? '·' : '✗';
  }

  private async get(path: string): Promise<unknown> {
    return this.session.request(path).catch(() => null);
  }

  private async load(): Promise<void> {
    const [doctor, update, metrics, policy, status] = await Promise.all([
      this.get('doctor'),
      this.get('update'),
      this.get('health/metrics'),
      this.get('update/policy'),
      this.get('update/status'),
    ]);
    if (doctor && !onlyTheUpdate(this.session.updating() === 'off', healthGlance(this.doctor()), doctor))
      this.doctor.set(doctor);
    this.update.set(update);
    this.metrics.set(metrics);
    this.policy.set(policy);
    this.updaterStatus.set((status as { updater?: unknown } | null)?.updater ?? null);
  }

  protected async runDoctor(): Promise<void> {
    if (this.running()) return;
    this.running.set(true);
    try {
      const result = await this.session.request('doctor');
      this.doctor.set(result);
      this.run.set({ at: new Date().toISOString(), result });
    } catch (e) {
      const error =
        e instanceof RequestError ? { status: e.status || undefined, message: e.message } : { message: String(e) };
      this.run.set({ at: new Date().toISOString(), error });
    } finally {
      this.running.set(false);
    }
  }

  protected confirm(): void {
    const asked = this.asked();
    this.asked.set(null);
    if (asked) void this.apply(asked.request);
  }

  private async apply(request: BaseUpdateQuestion['request']): Promise<void> {
    if (this.applying()) return;
    this.applying.set(true);
    let revision: string | null = null;
    try {
      const result = (await this.session.request('update/apply', {
        method: 'POST',
        body: JSON.stringify(request),
      })) as { outcome?: string; revision?: string | null; reasons?: string[]; recovery?: string[] };
      if (result.outcome === 'started') revision = result.revision ?? null;
      else
        this.updaterStatus.set({
          state: result.outcome,
          revision: result.revision,
          at: new Date().toISOString(),
          reasons: result.reasons ?? [],
          recovery: result.recovery ?? [],
        });
    } catch (e) {
      this.updaterStatus.set({
        state: 'refused',
        at: new Date().toISOString(),
        reasons: [String((e as Error).message)],
        recovery: [],
      });
    }
    // B-113: started means NERV stops, updates and restarts: stay busy until the new revision answers.
    if (revision) await this.awaitRestart(revision);
    this.applying.set(false);
    await this.load();
  }

  private async awaitRestart(revision: string): Promise<void> {
    const until = Date.now() + RESTART_WAIT_MS;
    while (Date.now() < until) {
      await new Promise((done) => setTimeout(done, 5000));
      const status = (await this.get('update/status')) as { updater?: { state?: string; revision?: string } } | null;
      const s = status?.updater;
      if (s && s.state !== 'running' && s.revision === revision) return;
      const u = (await this.get('update')) as { runningRevision?: string; restartRequired?: boolean } | null;
      if (u?.runningRevision === revision && !u.restartRequired) return;
    }
  }

  protected async dismiss(): Promise<void> {
    this.updaterStatus.set(null);
    await this.session.request('update/status/dismiss', { method: 'POST' }).catch(() => undefined);
  }
}
