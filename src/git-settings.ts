/**
 * F-239-T02: asks the owner which shared Git settings a repository keeps when a stop interrupted a coding job and they
 * are not those of before it (docs/decisions/coding-jobs.md): one notice per repository, and what his answer does. The
 * process that runs the jobs holds it; the queues, the lanes and the lander wait on `waits`. Plain TypeScript.
 */
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import type { AllowedCodingRepo } from './coding-job.ts';
import { recordGitEnd, recordGitStart } from './git-ledger.ts';
import { gitSettingsText, type GitSettingsAnswer, type GitSettingsQuestion } from './git-settings-text.ts';
import type { Ledger } from './ledger.ts';
import { answerGitSettings, askGitSettings, openGitSettings } from './shared-git-config.ts';

export { gitSettingsText };

export interface GitSettingsDecision {
  repo: string;
  /** The question's `id`. */
  id: string;
  answer: GitSettingsAnswer;
  /** The dashboard or the paired phone that it came from. */
  device: string;
}
/** `stale`: that is not the question any more; `rules`: the owner's rules refuse it. */
export type GitSettingsOutcome = 'done' | 'stale' | 'rules';
/** What the page's routes use. */
export interface GitSettingsApi {
  open(): GitSettingsQuestion[] | Promise<GitSettingsQuestion[]>;
  decide(decision: GitSettingsDecision): Promise<GitSettingsOutcome>;
}

/** The same over the calls to the process that runs the jobs. */
export const gitSettingsOver = (
  call: (method: 'gitSettings.open' | 'gitSettings.answer', params: Record<string, unknown>) => Promise<unknown>,
): GitSettingsApi => ({
  open: () => call('gitSettings.open', {}) as Promise<GitSettingsQuestion[]>,
  decide: (decision) => call('gitSettings.answer', { ...decision }) as Promise<GitSettingsOutcome>,
});

export class GitSettings implements GitSettingsApi {
  private readonly deps: {
    repos: () => readonly AllowedCodingRepo[];
    dataDir: string;
    language: () => 'en' | 'it';
    notify: (message: string) => void;
    ledger?: Ledger;
    /** The repository goes on: the lander takes up the landings asked for meanwhile. */
    answered?: (repo: string) => void;
  };
  constructor(deps: GitSettings['deps']) {
    this.deps = deps;
  }

  /** The Git folder of an allowed repository; undefined where there is none. */
  private common(repo: string): string | undefined {
    const allowed = this.deps.repos().find((r) => r.id === repo);
    if (!allowed) return undefined;
    try {
      return realpathSync.native(join(allowed.localPath, '.git'));
    } catch {
      return undefined;
    }
  }

  private question(repo: string): GitSettingsQuestion | undefined {
    const common = this.common(repo);
    const question = common && openGitSettings(common, this.deps.dataDir);
    if (!question) return undefined;
    // After the caller's transaction, which a refused start undoes.
    setImmediate(() => {
      try {
        // Answered meanwhile, or gone with the owner's own repair.
        if (openGitSettings(common, this.deps.dataDir)?.id !== question.id) return;
        askGitSettings(common, this.deps.dataDir, () =>
          this.deps.notify(gitSettingsText({ ...question, repo }, this.deps.language())),
        );
      } catch (e) {
        console.error(`The question about ${repo}'s Git settings was not said: ${e instanceof Error ? e.message : e}`);
      }
    });
    return { ...question, repo };
  }

  /** Whether the repository waits for the owner's answer; he is told once. */
  waits(repo: string): boolean {
    return this.question(repo) !== undefined;
  }

  open(): GitSettingsQuestion[] {
    return this.deps.repos().flatMap((r) => this.question(r.id) ?? []);
  }

  /** Does what the owner answered; false when `id` is not the question any more. */
  async answer(repo: string, id: string, answer: GitSettingsAnswer): Promise<boolean> {
    const common = this.common(repo);
    const done = common !== undefined && (await answerGitSettings(common, this.deps.dataDir, { id, answer }));
    if (done) this.deps.answered?.(repo);
    return done;
  }

  /** The owner's click, through the gate and into the ledger. */
  async decide({ repo, id, answer, device }: GitSettingsDecision): Promise<GitSettingsOutcome> {
    const { ledger } = this.deps;
    if (!ledger) throw new Error('No ledger.');
    let started: ReturnType<typeof recordGitStart>;
    try {
      started = recordGitStart(ledger, { action: 'settings', label: repo, device, answer });
    } catch {
      return 'rules';
    }
    let refused: string | undefined = 'failed';
    try {
      const done = await this.answer(repo, id, answer);
      refused = done ? undefined : 'stale';
      return done ? 'done' : 'stale';
    } finally {
      recordGitEnd(ledger, { ...started, action: 'settings', ...(refused ? { refused } : {}) });
    }
  }
}
