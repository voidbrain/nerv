import type { JobAsk, JobPressed } from '../../src/job-press.ts';
import { RequestError, type Session } from './session.ts';

/**
 * F-216-T11: the owner's press that starts a coding job, without a card. One ID for one press: when the answer is lost,
 * the next try sends the same ID, so the job that may run already is not started twice.
 */
export class JobPresser {
  private waits: { ask: string; press: string } | undefined;

  /** The run that started, or why nothing did. */
  async send(session: Session, ask: JobAsk, language: 'en' | 'it'): Promise<{ started: string } | { why: string }> {
    const what = JSON.stringify(ask);
    if (this.waits?.ask !== what) this.waits = { ask: what, press: crypto.randomUUID() };
    try {
      const { press } = this.waits;
      const done = (await session.request('coding/press', {
        method: 'POST',
        body: JSON.stringify({ press, ...ask }),
      })) as JobPressed;
      this.waits = undefined;
      if (done.started) return { started: done.started };
      const said = done.failure?.[language];
      return { why: said ? `${said.reason} ${said.next}` : '' };
    } catch (e) {
      // Refused before anything ran: the next press is a new one.
      if (e instanceof RequestError && e.status >= 400 && e.status < 500) this.waits = undefined;
      return { why: e instanceof Error ? e.message : '' };
    }
  }
}
