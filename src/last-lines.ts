/** F-174-T07: the last thing each running agent said, for the agents panel (GET /api/queues/agents). */
import type { StoreApi } from './runtime-api.ts';

/** A line of the panel, not the whole message. */
const LINE = 200;
/** What a job keeps is at most this many answers long; the rest waits for the next read. */
const PARTS = 10;

/** Each job's last words, read on from where the last read ended. */
export class LastLines {
  private readonly seen = new Map<string, { actions: number; output: number; line: string | null }>();
  private readonly jobs: Pick<StoreApi, 'codingJobActions' | 'codingJobOutput'>;
  constructor(jobs: Pick<StoreApi, 'codingJobActions' | 'codingJobOutput'>) {
    this.jobs = jobs;
  }

  async of(jobId: string): Promise<string | null> {
    const at = this.seen.get(jobId) ?? { actions: 0, output: 0, line: null };
    this.seen.set(jobId, at);
    try {
      for (let part = 0; part < PARTS; part++) {
        const read = await this.jobs.codingJobActions?.(jobId, at.actions);
        if (!read) break;
        if (read.reason) return await this.printed(jobId, at);
        for (const a of read.actions) if (a.kind === 'message') at.line = oneLine(a.title);
        at.actions = read.cursor;
        if (!read.more) break;
      }
    } catch {
      /* not read now: the last words known stay */
    }
    return at.line;
  }

  /** Forgets the jobs that ended. */
  keep(jobIds: readonly string[]): void {
    for (const id of this.seen.keys()) if (!jobIds.includes(id)) this.seen.delete(id);
  }

  /** A runner whose actions are not parsed: the last line it printed. */
  private async printed(jobId: string, at: { output: number; line: string | null }): Promise<string | null> {
    for (let part = 0; part < PARTS; part++) {
      const read = await this.jobs.codingJobOutput?.(jobId, at.output);
      if (!read?.text) break;
      at.output = read.offset;
      const last = read.text.split('\n').findLast((l) => l.trim());
      if (last) at.line = oneLine(last);
    }
    return at.line;
  }
}

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim().slice(0, LINE);
