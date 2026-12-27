import { Injectable, inject, signal } from '@angular/core';
import type { ChangeAnswer } from '../../src/change-explain.ts';
import { cloudCategoryAllowed } from '../../src/cloud-categories.ts';
import type { ModelSetup } from '../../src/model-setup.ts';
import { Session, RequestError } from './session.ts';

/** `lost`: the service does not answer, so what the model does is unknown. `unstopped`: a Stop did not work. */
export type ShownAnswer =
  | Exclude<ChangeAnswer, { state: 'working' } | { state: 'failed' }>
  | (Extract<ChangeAnswer, { state: 'working' }> & { unstopped?: boolean })
  | { state: 'failed'; reason: Extract<ChangeAnswer, { state: 'failed' }>['reason'] | 'lost'; cloud?: true };

/** What Explain is asked about: a job's commit, one file by its place in the list or all of them, and the language. */
export interface ExplainQuestion {
  jobId: string;
  head: string;
  file: number | null;
  language: 'it' | 'en';
}

const keyOf = (q: ExplainQuestion) => JSON.stringify([q.jobId, q.head, q.file, q.language]);
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

/**
 * F-216-T13 / F-216-T18: the questions of Explain and their answers. They live outside the job's panel: closed and
 * opened again, it shows the same question, still at work or answered.
 */
@Injectable({ providedIn: 'root' })
export class ChangeExplains {
  private readonly session = inject(Session);
  private readonly answers = signal<ReadonlyMap<string, ShownAnswer>>(new Map());
  private readonly routes = new Map<string, 'cloud' | undefined>();
  /** True only when the cloud route is enabled and the owner allowed `code`. Defaults to false. */
  readonly cloudAllowed = signal(false);

  applyCloud(cloud?: ModelSetup['models']['cloud']): void {
    this.cloudAllowed.set(Boolean(cloud?.enabled && cloudCategoryAllowed(cloud.categories, 'code')));
  }

  async refreshCloud(): Promise<void> {
    try {
      const setup = (await this.session.request('models')) as ModelSetup;
      this.applyCloud(setup?.models?.cloud);
    } catch {
      this.cloudAllowed.set(false);
    }
  }

  of(q: ExplainQuestion): ShownAnswer | undefined {
    const shown = this.answers().get(keyOf(q));
    if (shown?.state === 'ready' && shown.cloud && !this.cloudAllowed()) return undefined;
    return shown;
  }

  /** Asks, and follows the question to its end; false when the job may have a newer commit. */
  async ask(q: ExplainQuestion, route?: 'cloud'): Promise<boolean> {
    if (this.of(q)?.state === 'working') return true;
    this.routes.set(keyOf(q), route);
    this.tell(q, { state: 'working', ms: 0, writing: true, ...(route ? { cloud: true } : {}) });
    try {
      let answer = await this.send(q, undefined, route);
      while (answer.state === 'working') {
        const now = this.of(q);
        this.tell(q, now?.state === 'working' && now.unstopped ? { ...answer, unstopped: true } : answer);
        // The service answers after a second at the latest, so this counts the seconds.
        answer = await this.send(q, 'watch', route);
      }
      this.tell(q, answer);
      return true;
    } catch {
      this.tell(q, { state: 'failed', reason: 'lost', ...(route ? { cloud: true } : {}) });
      return false;
    }
  }

  /** Stops the model; the question that `ask` follows then ends as stopped, or says that the Stop did not work. */
  async stop(q: ExplainQuestion): Promise<void> {
    const route = this.routes.get(keyOf(q));
    const mark = (unstopped: boolean) => {
      const now = this.of(q);
      if (now?.state === 'working') this.tell(q, { ...now, unstopped });
    };
    mark(false);
    await this.send(q, 'stop', route).catch(() => mark(true));
  }

  private async send(
    { jobId, head, file, language }: ExplainQuestion,
    act?: 'watch' | 'stop',
    route?: 'cloud',
  ): Promise<ChangeAnswer> {
    const asked = {
      head,
      language,
      ...(file === null ? {} : { file }),
      ...(act ? { do: act } : {}),
      ...(route ? { route } : {}),
    };
    for (let tries = 0; ; tries++)
      try {
        return (await this.session.request(`coding/jobs/${encodeURIComponent(jobId)}/explain`, {
          method: 'POST',
          body: JSON.stringify(asked),
        })) as ChangeAnswer;
      } catch (error) {
        // The model goes on while the line is down for a moment.
        if (!(error instanceof RequestError) || error.status || tries >= 5) throw error;
        await pause(2000);
      }
  }

  private tell(q: ExplainQuestion, answer: ShownAnswer): void {
    this.answers.update((all) => new Map(all).set(keyOf(q), answer));
  }
}
