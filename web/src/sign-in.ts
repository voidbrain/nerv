import { Component, computed, inject, signal } from '@angular/core';
import { BxButton } from '@voidbrain/bricks/components';
import { BROWSER_WORDS } from './browser-sign-in-words.ts';
import { Language } from './language.ts';
import { Session, type SignInFailure } from './session.ts';

/** F-130-T01: the dashboard's sign-in box over the shared Session (same rules as live.js). */
@Component({
  selector: 'nerv-sign-in',
  imports: [BxButton],
  host: { class: 'nerv-sign-in' },
  template: `
    @if (!session.resuming()) {
    <section aria-labelledby="signin-title">
      <h2 id="signin-title">{{ t().signInTitle }}</h2>
      <p>{{ t().signInHint }}</p>
      <form (submit)="$event.preventDefault(); submit(value.value); value.value = ''">
        <label for="signin-value">{{ t().signInLabel }}</label>
        <input id="signin-value" #value type="password" autocomplete="off" placeholder="XXXX-XXXX" />
        <bx-button type="submit" variant="primary">{{ t().signInButton }}</bx-button>
      </form>
      @if (message()) {
        <p role="alert" class="error">{{ message() }}</p>
      }
    </section>
    }
  `,
  styles: `
    section {
      max-width: 560px;
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 16px;
    }
    h2 {
      margin-top: 0;
      font-size: 18px;
    }
    p {
      color: var(--muted);
      font-size: 14px;
    }
    form {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      align-items: center;
    }
    label {
      flex-basis: 100%;
      font-size: 13px;
    }
    input {
      flex: 1 1 12em;
      background: var(--bg);
      color: var(--text);
      border: 1px solid var(--border);
      border-radius: 4px;
      padding: 8px;
    }
    bx-button {
      --bx-control-height: 0;
      --bx-control-letter-spacing: normal;
      --bx-control-padding: 7px 13px;
      --bx-control-radius: 4px;
      --bx-font-size-md: 1em;
      --bx-font-weight-medium: 600;
    }
    input:focus-visible {
      outline: 3px solid var(--accent);
      outline-offset: 2px;
    }
    .error {
      color: var(--danger);
    }
  `,
})
export class SignIn {
  protected readonly session = inject(Session);
  private readonly language = inject(Language);
  protected readonly t = this.language.t;
  private readonly failure = signal<SignInFailure | null>(null);
  /** The same words for the same failures everywhere (i18n.ts). */
  protected readonly message = computed(() => {
    const t = this.t();
    const failure = this.failure() ?? this.session.startFailure();
    const ended = this.session.ended();
    if (failure)
      return {
        'installed-only': t.pairInstalledOnly,
        limit: t.pairLimit,
        full: t.pairFull,
        offline: t.connectionError,
        pair: t.pairError,
        code: t.codeError,
      }[failure];
    if (ended === 'old') return BROWSER_WORDS[this.language.lang()].old;
    return ended === 'device' ? t.deviceEnded : ended === 'session' ? t.sessionEnded : '';
  });

  protected async submit(value: string) {
    this.failure.set(await this.session.signIn(value));
    // F-130-T59: a pasted token signs the browser in, and the tab lets it go.
    void this.session.remember();
  }
}
