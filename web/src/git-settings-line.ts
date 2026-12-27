import { Component, DOCUMENT, DestroyRef, computed, effect, inject, signal, untracked } from '@angular/core';
import { BxAlert, BxButton } from '@voidbrain/bricks/components';
import {
  GIT_SETTINGS_WORDS,
  gitSettingsKeys,
  gitSettingsNoKeys,
  gitSettingsWhy,
  type GitSettingsAnswer,
  type GitSettingsQuestion,
} from '../../src/git-settings-text.ts';
import { Language } from './language.ts';
import { LiveFeed } from './live-feed.ts';
import { RequestError, Session } from './session.ts';

/** How often it is asked for while the page is open; a message in the inbox asks at once. */
const EVERY_MS = 30_000;

/**
 * F-239-T02: above every page, the queues and the inbox too, while a repository waits for the owner's answer about its
 * shared Git settings: why, which keys differ, and a button for each answer. The words come from
 * src/git-settings-text.ts; Bricks draws the alert and the buttons.
 */
@Component({
  selector: 'nerv-git-settings',
  imports: [BxAlert, BxButton],
  template: `
    @for (q of shown(); track q.repo) {
      <bx-alert tone="warn" announce="polite" data-testid="git-settings">
        <p>
          <strong>{{ q.title }}</strong>
        </p>
        <p>{{ q.why }}</p>
        @if (q.noKeys) {
          <p>{{ q.noKeys }}</p>
        }
        @if (q.keys.length) {
          <p>{{ words().differs }}</p>
          <ul>
            @for (key of q.keys; track $index) {
              <li>{{ key }}</li>
            }
          </ul>
        }
        @if (trouble()[q.repo]; as said) {
          <p role="alert">{{ said }}</p>
        }
        <div bx-alert-actions class="answers">
          @for (answer of q.answers; track answer) {
            <bx-button variant="secondary" [disabled]="busy()" (pressed)="choose(q, answer)">{{
              words()[answer]
            }}</bx-button>
          }
        </div>
      </bx-alert>
    }
  `,
  styles: `
    p,
    ul {
      margin: var(--bx-space-1) 0;
      overflow-wrap: anywhere;
    }
    .answers {
      display: flex;
      flex-wrap: wrap;
      gap: var(--bx-space-2);
    }
  `,
})
export class GitSettingsLine {
  private readonly session = inject(Session);
  private readonly lang = inject(Language).lang;
  private readonly questions = signal<GitSettingsQuestion[]>([]);
  protected readonly words = computed(() => GIT_SETTINGS_WORDS[this.lang()]);
  protected readonly busy = signal(false);
  /** By repository: why the last answer did nothing. */
  protected readonly trouble = signal<Record<string, string>>({});
  protected readonly shown = computed(() =>
    this.questions().map((q) => ({
      repo: q.repo,
      id: q.id,
      answers: q.answers,
      title: this.words().title.replace('{repo}', q.repo),
      why: gitSettingsWhy(q, this.lang()),
      keys: gitSettingsKeys(q, this.lang()),
      noKeys: gitSettingsNoKeys(q, this.lang()),
    })),
  );

  constructor() {
    const document = inject(DOCUMENT),
      feed = inject(LiveFeed);
    const look = () => {
      if (!document.hidden && this.session.token()) void this.look();
    };
    const newest = computed(() => feed.history()?.newest);
    effect(() => {
      if (!this.session.token()) this.questions.set([]);
      newest();
      untracked(look);
    });
    const timer = setInterval(look, EVERY_MS);
    document.addEventListener('visibilitychange', look);
    inject(DestroyRef).onDestroy(() => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', look);
    });
  }

  private async look(): Promise<void> {
    try {
      const { questions } = (await this.session.request('git-settings')) as { questions: GitSettingsQuestion[] };
      // The same question again leaves the page, and a button in focus, as it is.
      if (JSON.stringify(questions) !== JSON.stringify(this.questions())) this.questions.set(questions);
    } catch {
      // What was shown stays: the next look, or an answer, says more.
    }
  }

  protected async choose({ repo, id }: { repo: string; id: string }, answer: GitSettingsAnswer): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    let said = '';
    try {
      await this.session.request('git-settings', { method: 'POST', body: JSON.stringify({ repo, id, answer }) });
    } catch (e) {
      const { changed, failed } = this.words();
      said = e instanceof RequestError && e.status === 409 ? changed : e instanceof RequestError ? e.message : failed;
    }
    this.trouble.update((all) => ({ ...all, [repo]: said }));
    await this.look();
    this.busy.set(false);
  }
}
