import type { DateLanguage } from './dates.ts';

const WORDS = {
  en: (repo: string, why: string) => `the worktree sweep of ${repo} failed (${why})`,
  it: (repo: string, why: string) => `la pulizia dei worktree di ${repo} non è riuscita (${why})`,
};

/** The queue supervisor's worktree sweeps of every coding repository (B-440-T01), and why the last ones failed (B-628). */
export class Sweeps {
  private readonly deps: { repos: () => readonly string[]; sweep?: ((repo: string) => Promise<void>) | undefined };
  /** The repositories a sweep is running in now, with that sweep. */
  private readonly running = new Map<string, Promise<void>>();
  private readonly failed = new Map<string, string>();
  constructor(deps: Sweeps['deps']) {
    this.deps = deps;
  }

  /**
   * Sweeps every repository in the background (one sweep per repository at a time). Review of #2024: a repository
   * already being swept is not swept again, and the promise waits for that sweep too.
   */
  all(): Promise<void> {
    const { sweep } = this.deps;
    if (!sweep) return Promise.resolve();
    const all: Promise<void>[] = [];
    for (const repo of this.deps.repos()) {
      const running = this.running.get(repo);
      if (running) {
        all.push(running);
        continue;
      }
      const run = sweep(repo)
        .then(() => void this.failed.delete(repo))
        .catch((error: unknown) => {
          const why = error instanceof Error ? error.message : String(error);
          this.failed.set(repo, why);
          console.error(`Worktree sweep of ${repo} failed: ${why}`);
        })
        .finally(() => this.running.delete(repo));
      this.running.set(repo, run);
      all.push(run);
    }
    return Promise.all(all).then(() => undefined);
  }

  /** Which repositories' last sweep failed and why, to end a queue's wait with; empty when none did. */
  why(language: DateLanguage): string {
    return [...this.failed].map(([repo, why]) => `; ${WORDS[language](repo, why)}`).join('');
  }
  /** The same as sentences, to end a notice with. */
  sentences(language: DateLanguage): string {
    const all = [...this.failed].map(([repo, why]) => WORDS[language](repo, why));
    return all.map((text) => ` ${text[0]!.toUpperCase()}${text.slice(1)}.`).join('');
  }
}
