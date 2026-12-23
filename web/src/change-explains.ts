import { Injectable, inject, signal } from '@angular/core';
import type { ChangeAnswer } from '../../src/change-explain.ts';
import { Session, RequestError } from './session.ts';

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
 * F-216-T13: the questions of Explain and their answers. They live outside the job's panel: closed and opened again, it
 * shows the same question, still at work or answered.
 */
@Injectable({ providedIn: 'root' })
export class ChangeExplains {
  private readonly session = inject(Session);
  private readonly answers = signal<ReadonlyMap<string, ChangeAnswer>>(new Map());

  of(q: ExplainQuestion): ChangeAnswer | undefined {
    return this.answers().get(keyOf(q));
  }

  /** Asks, and follows the question to its end; false when the job may have a newer commit. */
  async ask(q: ExplainQuestion): Promise<boolean> {
    if (this.of(q)?.state === 'working') return true;
    this.tell(q, { state: 'working', ms: 0, writing: true });
    try {
      let answer = await this.send(q);
      while (answer.state === 'working') {
        this.tell(q, answer);
        // The service answers after a second at the latest, so this counts the seconds.
        answer = await this.send(q, 'watch');
      }
      this.tell(q, answer);
      return true;
    } catch {
      this.tell(q, { state: 'failed', reason: 'model' });
      return false;
    }
  }

  /** Stops the model; the question that `ask` follows then ends as stopped. */
  async stop(q: ExplainQuestion): Promise<void> {
    await this.send(q, 'stop').catch(() => undefined);
  }

  private async send({ jobId, head, file, language }: ExplainQuestion, act?: 'watch' | 'stop'): Promise<ChangeAnswer> {
    const asked = { head, language, ...(file === null ? {} : { file }), ...(act ? { do: act } : {}) };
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

  private tell(q: ExplainQuestion, answer: ChangeAnswer): void {
    this.answers.update((all) => new Map(all).set(keyOf(q), answer));
  }
}
