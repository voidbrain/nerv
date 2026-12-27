import { Component, inject, output, signal } from '@angular/core';
import { BxButton, BxDisclosure, BxFormField, BxInput, BxListRow } from '@voidbrain/bricks/components';
import type { SavedConnection } from '../../src/database-address.ts';
import { Language } from './language.ts';
import { RequestError, Session } from './session.ts';

const KINDS = { sqlite: 'SQLite', postgresql: 'PostgreSQL', mysql: 'MySQL' };

/**
 * F-174-T79: the saved connections of the Database window (GET, POST and DELETE /api/databases/connections). The base
 * splits a pasted address and gives its password to the Keychain; both fields are emptied as soon as they are sent, and
 * no password ever comes back. A file opens through the window; servers wait for F-174-T80.
 */
@Component({
  selector: 'nerv-database-connections',
  imports: [BxButton, BxDisclosure, BxFormField, BxInput, BxListRow],
  template: `
    <bx-disclosure data-testid="dc-saved" [summary]="t().dcTitle" (openChange)="$event && load()">
      <ul>
        @for (c of saved(); track c.label) {
          <li>
            <bx-list-row [label]="c.label" [detail]="where(c)">
              <span bx-list-row-trailing class="does">
                @if (c.path; as path) {
                  <bx-button size="sm" data-testid="dc-open" [ariaLabel]="t().dcOpen + ' ' + c.label" (pressed)="open.emit(path)">{{ t().dcOpen }}</bx-button>
                }
                <bx-button size="sm" variant="ghost" data-testid="dc-remove" [ariaLabel]="t().dcRemove + ' ' + c.label" [disabled]="busy()" (pressed)="remove(c)">{{ t().dcRemove }}</bx-button>
              </span>
            </bx-list-row>
          </li>
        } @empty {
          <li class="meta">{{ t().dcNone }}</li>
        }
      </ul>
      <p class="meta">{{ t().dcAbout }}</p>
      @if (!keychain()) {
        <p class="meta" data-testid="dc-no-keychain">{{ t().dcNoKeychain }}</p>
      }
      <!-- The browser keeps nothing that is typed here: an address may hold a password. -->
      <form autocomplete="off" (submit)="$event.preventDefault(); save()">
        <bx-form-field [label]="t().dcName">
          <bx-input data-testid="dc-name" [value]="name()" (valueChange)="name.set($event)" />
        </bx-form-field>
        <bx-form-field [label]="t().dcAddress" [hint]="t().dcAddressHint">
          <bx-input data-testid="dc-address" [value]="address()" (valueChange)="address.set($event)" />
        </bx-form-field>
        @if (keychain()) {
          <bx-form-field [label]="t().dcPassword" [hint]="t().dcPasswordHint">
            <bx-input data-testid="dc-password" type="password" [value]="password()" (valueChange)="password.set($event)" />
          </bx-form-field>
        }
        <bx-button type="submit" size="sm" variant="primary" data-testid="dc-save" [disabled]="busy() || !name().trim() || !address().trim()">{{ t().dcSave }}</bx-button>
      </form>
      <p class="meta" role="status" data-testid="dc-said">{{ said() }}</p>
    </bx-disclosure>
  `,
  styles: `
    :host {
      display: block;
      padding: 8px 8px 0;
    }
    ul {
      display: grid;
      gap: 4px;
      margin: 8px 0;
      padding: 0;
      list-style: none;
    }
    .does {
      display: flex;
      gap: 4px;
    }
    .meta {
      margin: 0;
      font-size: inherit;
      color: var(--muted);
    }
    form {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(min(100%, 200px), 1fr));
      gap: 8px;
      align-items: start;
      margin: 8px 0;
    }
    form > bx-button {
      grid-column: 1 / -1;
    }
  `,
})
export class DatabaseConnectionsList {
  private readonly session = inject(Session);
  protected readonly t = inject(Language).t;
  /** The path of the file to open. */
  readonly open = output<string>();
  protected readonly saved = signal<SavedConnection[]>([]);
  /** False on a base without the macOS Keychain, where a server is saved without its password. */
  protected readonly keychain = signal(true);
  protected readonly name = signal('');
  protected readonly address = signal('');
  protected readonly password = signal('');
  protected readonly busy = signal(false);
  protected readonly said = signal('');

  protected where(c: SavedConnection): string {
    return `${KINDS[c.kind]} · ${c.path ?? `${c.user}@${c.host}:${c.port}/${c.database}`}`;
  }
  protected load(): Promise<boolean> {
    return this.ask('GET');
  }
  protected async save(): Promise<void> {
    if (this.busy() || !this.name().trim() || !this.address().trim()) return;
    const password = this.password();
    const asked = { label: this.name(), address: this.address(), ...(password && { password }) };
    // Either may hold the password, so neither stays, saved or not.
    this.address.set('');
    this.password.set('');
    if (await this.ask('POST', asked)) {
      this.name.set('');
      this.said.set(this.t().dcDone);
    }
  }
  protected async remove(c: SavedConnection): Promise<void> {
    if (await this.ask('DELETE', { label: c.label })) this.said.set(this.t().dcRemoved);
  }

  private async ask(method: string, asked?: object): Promise<boolean> {
    this.busy.set(true);
    this.said.set('');
    try {
      const init = { method, ...(asked && { body: JSON.stringify(asked) }) };
      const got = (await this.session.request('databases/connections', init)) as {
        connections: SavedConnection[];
        keychain: boolean;
      };
      this.saved.set(got.connections);
      this.keychain.set(got.keychain);
      return true;
    } catch (e) {
      this.said.set(this.problem(e));
      return false;
    } finally {
      this.busy.set(false);
    }
  }
  private problem(e: unknown): string {
    const t = this.t();
    if (!(e instanceof RequestError)) return t.tmOffline;
    const known: Record<string, string> = {
      label: t.dcBadName,
      'label-used': t.dcNameUsed,
      address: t.dcBadAddress,
      password: t.dcBadPassword,
      'no-keychain': t.dcNoKeychain,
      elsewhere: t.dcElsewhere,
      keychain: t.dcKeychain,
      gone: t.dcGone,
      off: t.tmSignIn,
    };
    return known[e.code ?? ''] ?? e.message;
  }
}
