import { afterNextRender, Component, computed, ElementRef, inject, Injector, signal } from '@angular/core';
import {
  BxButton,
  BxCombobox,
  BxFormField,
  BxInput,
  BxListRow,
  type ComboboxOption,
} from '@voidbrain/bricks/components';
import type { SshConfigNote, SshConfigRead } from '../../src/ssh-config.ts';
import { SSH_HOSTS_MAX, SSH_LABEL_MAX, type SshHost } from '../../src/ssh-hosts-limits.ts';
import { Language } from './language.ts';
import { RequestError, Session } from './session.ts';
import { Panel } from './ui.ts';

const NOTE = {
  broken: 'shNoteBroken',
  include: 'shNoteInclude',
  limit: 'shNoteLimit',
  match: 'shNoteMatch',
  name: 'shNoteName',
} as const satisfies Record<SshConfigNote, string>;

/**
 * F-174-T24 (docs/decisions/coding-remote-hosts.md, section 2): SSH hosts on /full, beside Settings. The saved ones
 * (GET /api/ssh-hosts, label and name) with Remove, and Add a host: only then is the owner's SSH config read (GET
 * /api/ssh-config), its hosts offered in a 🧱 Bricks combobox with their address, and one saved with a label (POST
 * /api/ssh-hosts). The addresses live in this component while the form is open and nowhere else; nothing connects.
 */
@Component({
  selector: 'nerv-ssh-hosts-panel',
  imports: [BxButton, BxCombobox, BxFormField, BxInput, BxListRow, Panel],
  template: `
    <nerv-panel [heading]="t().shTitle" headingId="dash-ssh-hosts" id="ssh-hosts">
      @if (hosts(); as saved) {
        <span panel-meta class="meta" data-testid="sh-count">{{ saved.length }} / {{ most }} {{ t().shSaved }}</span>
      }
      <p class="meta">{{ t().shAbout }}</p>
      @if (hosts(); as saved) {
        <ul>
          @for (h of saved; track h.alias) {
            <li [attr.data-host]="h.alias">
              <bx-list-row [label]="h.label" [detail]="h.alias" icon="terminal">
                <bx-button
                  bx-list-row-trailing
                  size="sm"
                  variant="ghost"
                  data-testid="sh-remove"
                  [ariaLabel]="t().shRemove + ' ' + h.label"
                  [disabled]="busy()"
                  (pressed)="remove(h)"
                  >{{ t().shRemove }}</bx-button
                >
              </bx-list-row>
            </li>
          } @empty {
            <li class="meta">{{ t().shNone }}</li>
          }
        </ul>
        @if (saved.length >= most) {
          <p class="meta" data-testid="sh-full">{{ t().shFull }}</p>
        } @else {
          <bx-button
            size="sm"
            variant="secondary"
            data-testid="sh-add"
            controls="sh-form"
            [expanded]="offer() !== null"
            [disabled]="busy()"
            (pressed)="toggle()"
            >{{ offer() ? t().shCancel : t().shAdd }}</bx-button
          >
        }
      }
      <div id="sh-form">
        @if (offer(); as o) {
          @if (o.state === 'missing') {
            <p class="meta" data-testid="sh-empty">{{ t().shMissing }}</p>
          } @else if (o.state === 'unreadable') {
            <p class="danger" data-testid="sh-empty">{{ t().shUnreadable }}</p>
          } @else if (!options().length) {
            <p class="meta" data-testid="sh-empty">{{ t().shNothing }}</p>
          } @else {
            <form (submit)="$event.preventDefault(); save()">
              <div class="field">
                <label for="sh-host">{{ t().shHost }}</label>
                <bx-combobox
                  data-testid="sh-host"
                  inputId="sh-host"
                  [listboxLabel]="t().shHost"
                  [placeholder]="t().shPick"
                  [options]="options()"
                  [value]="alias()"
                  (valueChange)="pick($event)"
                  [sortable]="false"
                  [emptyText]="t().shNoMatch"
                />
              </div>
              <bx-form-field [label]="t().shLabel" [error]="labelProblem()">
                <bx-input data-testid="sh-label" [value]="label()" (valueChange)="label.set($event)" />
              </bx-form-field>
              <bx-button
                type="submit"
                size="sm"
                variant="primary"
                data-testid="sh-save"
                [disabled]="busy() || !alias() || !label().trim() || !!labelProblem()"
                >{{ t().shSave }}</bx-button
              >
            </form>
          }
          @if (o.notes.length) {
            <div class="meta" data-testid="sh-notes">
              {{ t().shLeftOut }}
              <ul class="notes">
                @for (n of o.notes; track n) {
                  <li>{{ t()[noteKey[n]] }}</li>
                }
              </ul>
            </div>
          }
        }
      </div>
      <p role="status" data-testid="sh-status" [class]="failed() ? 'danger' : 'ok'">{{ failed() || said() }}</p>
    </nerv-panel>
  `,
  styles: `
    :host {
      display: block;
      font-size: 0.85rem;
    }
    /* The Bricks parts read the Bricks tokens: map them to the workspace's. */
    nerv-panel {
      --bx-text: var(--text);
      --bx-text-muted: var(--muted);
      --bx-border: var(--border);
      --bx-accent: var(--accent);
      --bx-on-accent: var(--brand-fg);
      --bx-surface-raised: var(--panel2);
      --bx-control-bg: var(--panel2);
      --bx-control-fg: var(--text);
      --bx-control-border: var(--border);
      --bx-listbox-bg: var(--panel2);
      --bx-listbox-border: var(--border);
      --bx-listbox-active: var(--accent);
      --bx-list-row-bg: var(--panel2);
      --bx-list-row-border: var(--border);
      --bx-list-row-detail: var(--muted);
      --bx-form-field-label: var(--muted);
      --bx-form-field-error: var(--danger);
    }
    .ok {
      color: var(--ok);
    }
    .danger {
      color: var(--danger);
    }
    .meta {
      color: var(--muted);
    }
    p {
      margin: 0 0 var(--bx-space-2);
    }
    p:empty {
      margin: 0;
    }
    ul {
      display: grid;
      gap: var(--bx-space-2);
      list-style: none;
      margin: 0 0 var(--bx-space-2);
      padding: 0;
    }
    .notes {
      display: block;
      list-style: disc;
      padding-inline-start: var(--bx-space-4);
    }
    form {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(min(100%, 240px), 1fr));
      gap: var(--bx-space-3);
      align-items: start;
      margin: var(--bx-space-3) 0;
    }
    form > bx-button {
      grid-column: 1 / -1;
    }
    .field {
      display: flex;
      flex-direction: column;
      gap: var(--bx-form-field-gap);
      min-width: 0;
    }
    .field label {
      margin: 0;
      color: var(--muted);
      font-size: var(--bx-font-size-sm);
      font-weight: var(--bx-font-weight-medium);
    }
    /* The simple page's global rules put space above every field and label. */
    form ::ng-deep :is(input, label) {
      margin-top: 0;
    }
  `,
})
export class SshHostsPanel {
  private readonly session = inject(Session);
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  protected readonly t = inject(Language).t;
  protected readonly most = SSH_HOSTS_MAX;
  protected readonly noteKey = NOTE;
  protected readonly hosts = signal<SshHost[] | null>(null);
  /** The config's hosts, only while the form is open. */
  protected readonly offer = signal<SshConfigRead | null>(null);
  protected readonly alias = signal('');
  protected readonly label = signal('');
  protected readonly busy = signal(false);
  protected readonly done = signal<'' | 'shDone' | 'shRemoved'>('');
  protected readonly failed = signal('');
  protected readonly said = computed(() => {
    const done = this.done();
    return done ? this.t()[done] : '';
  });
  protected readonly options = computed<ComboboxOption[]>(() => {
    const saved = new Set(this.hosts()?.map((h) => h.alias));
    return (this.offer()?.hosts ?? [])
      .filter((h) => !saved.has(h.alias))
      .map((h) => ({
        value: h.alias,
        label: h.alias,
        hint: h.via ? `${h.address} · ${this.t().shVia} ${h.via}` : h.address,
      }));
  });
  protected readonly labelProblem = computed(() => {
    const label = this.label().trim();
    if (label.length > SSH_LABEL_MAX) return this.t().shLabelLong;
    return this.hosts()?.some((h) => h.label.toLowerCase() === label.toLowerCase()) ? this.t().shLabelUsed : '';
  });

  constructor() {
    void this.run(async () => this.hosts.set(await this.call('ssh-hosts')));
  }

  /** The host picked: its name is the label until the owner writes another. */
  protected pick(alias: string): void {
    if (!this.label().trim() || this.label() === this.alias()) this.label.set(alias);
    this.alias.set(alias);
  }

  protected async toggle(): Promise<void> {
    if (this.offer()) return this.close();
    await this.run(async () => this.offer.set((await this.session.request('ssh-config')) as SshConfigRead));
  }

  protected async save(): Promise<void> {
    if (this.busy() || !this.alias() || !this.label().trim() || this.labelProblem()) return;
    await this.run(async () => {
      const body = JSON.stringify({ alias: this.alias(), label: this.label() });
      this.hosts.set(await this.call('ssh-hosts', { method: 'POST', body }));
      this.close();
      this.done.set('shDone');
      this.refocus();
    });
  }

  protected async remove(h: SshHost): Promise<void> {
    await this.run(async () => {
      this.hosts.set(await this.call('ssh-hosts', { method: 'DELETE', body: JSON.stringify({ alias: h.alias }) }));
      this.done.set('shRemoved');
      this.refocus();
    });
  }

  private close(): void {
    this.offer.set(null);
    this.alias.set('');
    this.label.set('');
  }

  /** The control just used is gone: the keyboard goes on from Add a host, or from Remove when 8 are saved. */
  private refocus(): void {
    const find = (id: string) => this.host.querySelector<HTMLElement>(`[data-testid="${id}"] button`);
    afterNextRender(() => (find('sh-add') ?? find('sh-remove'))?.focus(), { injector: this.injector });
  }

  private async call(path: string, init?: RequestInit): Promise<SshHost[]> {
    return ((await this.session.request(path, init)) as { hosts: SshHost[] }).hosts;
  }

  private async run(work: () => Promise<void>): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.done.set('');
    this.failed.set('');
    try {
      await work();
    } catch (e) {
      if (e instanceof RequestError && e.status === 401) return;
      const refused = e instanceof RequestError && e.status === 403;
      if (refused) {
        this.hosts.set(null);
        this.close();
      }
      this.failed.set(refused ? this.t().shPhoneOff : (e as Error).message);
    } finally {
      this.busy.set(false);
    }
  }
}
