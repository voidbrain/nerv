import type { DatabaseSync } from 'node:sqlite';
import type { DateLanguage } from './dates.ts';
import { notJudged, otherCopy, SweepFailed } from './disk-guard.ts';

/** B-559-T02: an entry the sweep did not reach, or worktrees it could not judge, are said from this many nights in a row. */
const UNREACHED_NIGHTS = 3;

const WORDS = {
  en: {
    failed: (repo: string, why: string, branch: string) =>
      `the worktree sweep of ${repo} failed (${why})${branch && `, with a copy of its tool that is not the one on origin/${branch}`}`,
    head: 'The clean-up of old work folders and leftovers needs a look.',
    refused: (repo: string, n: string, name: string) =>
      `${repo}: of the folders ${name}, ${n} could not be removed; the service log says why`,
    unreached: (repo: string, n: string, name: string) =>
      `${repo}: the folders ${name} were not reached for ${n} nights in a row`,
    unseen: (repo: string, why: string, name: string) =>
      `${repo}: the folders ${name} were not looked at${why && ` (${why})`}`,
    unjudged: (repo: string, why: string) =>
      `${repo}: for ${UNREACHED_NIGHTS} nights in a row some worktrees could not be judged, so they stay (${why})`,
  },
  it: {
    failed: (repo: string, why: string, branch: string) =>
      `la pulizia dei worktree di ${repo} non è riuscita (${why})${branch && `, con una copia dello strumento diversa da quella su origin/${branch}`}`,
    head: 'La pulizia delle vecchie cartelle di lavoro e dei residui va controllata.',
    refused: (repo: string, n: string, name: string) =>
      `${repo}: delle cartelle ${name}, ${n} non si sono potute eliminare; il perché è nel log del servizio`,
    unreached: (repo: string, n: string, name: string) =>
      `${repo}: le cartelle ${name} non sono state raggiunte per ${n} notti di fila`,
    unseen: (repo: string, why: string, name: string) =>
      `${repo}: le cartelle ${name} non sono state controllate${why && ` (${why})`}`,
    unjudged: (repo: string, why: string) =>
      `${repo}: per ${UNREACHED_NIGHTS} notti di fila non si è potuto dire se certi worktree servono ancora, quindi restano (${why})`,
  },
};
const sentence = (text: string): string => `${text[0]!.toUpperCase()}${text.slice(1)}.`;

/**
 * Something of a sweep that needs the owner: which folders (for a failure, the branch whose copy of the tool is another
 * one, or none), and how many or why.
 */
interface Trouble {
  kind: Exclude<keyof (typeof WORDS)['en'], 'head'>;
  name: string;
  detail: string;
}

/** What a line of the report has for the owner; none for an ordinary line, or one of a form not known here. */
function troublesIn(line: string): Trouble[] {
  const name = /^\S+\*/.exec(line)?.[0];
  if (!name) return [];
  const refused = /[;:] ([1-9]\d*) refused\b/.exec(line)?.[1];
  const nights = /: not reached, (\d+) nights?\b/.exec(line)?.[1];
  const unseen = /: not looked at\b:?\s*([^;]*)/.exec(line)?.[1];
  return [
    ...(refused ? [{ kind: 'refused' as const, name, detail: refused }] : []),
    ...(Number(nights) >= UNREACHED_NIGHTS ? [{ kind: 'unreached' as const, name, detail: nights! }] : []),
    ...(unseen === undefined ? [] : [{ kind: 'unseen' as const, name, detail: unseen.trim() }]),
  ];
}

/** The queue supervisor's worktree sweeps of every coding repository (B-440-T01), and why the last ones failed (B-628). */
export class Sweeps {
  private readonly deps: {
    db: DatabaseSync;
    repos: () => readonly string[];
    sweep?: ((repo: string) => Promise<readonly string[] | void>) | undefined;
    now: () => Date;
  };
  /** The repositories a sweep is running in now, with that sweep. */
  private readonly running = new Map<string, Promise<void>>();
  private readonly failed = new Map<string, { why: string; branch: string }>();
  constructor(deps: Sweeps['deps']) {
    this.deps = deps;
    // B-559-T02: what needs the owner, and whether it was said. In the database: the night's update restarts NERV before
    // the quiet hours end, and a restart repeats nothing.
    deps.db.exec(
      'CREATE TABLE IF NOT EXISTS sweep_notices(repo TEXT NOT NULL, kind TEXT NOT NULL, name TEXT NOT NULL, detail TEXT NOT NULL, said INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(repo, kind, name))',
    );
    // The day from which every sweep of a repository found worktrees it could not judge.
    deps.db.exec('CREATE TABLE IF NOT EXISTS sweep_unjudged(repo TEXT PRIMARY KEY, since INTEGER NOT NULL)');
  }

  /**
   * Sweeps every repository in the background (one sweep per repository at a time). Review of #2024: a repository
   * already being swept is not swept again, and the promise waits for that sweep too. B-559-T02: the sweeps that ended
   * well are one line in the log, with what they said.
   */
  all(): Promise<void> {
    const { sweep } = this.deps;
    if (!sweep) return Promise.resolve();
    const all: Promise<void>[] = [];
    const well = new Map<string, string>();
    const repos = [...this.deps.repos()];
    for (const repo of repos) {
      const running = this.running.get(repo);
      if (running) {
        all.push(running);
        continue;
      }
      const run = sweep(repo)
        .then((lines) => {
          this.failed.delete(repo);
          if (lines && this.ended(repo, lines)) well.set(repo, [repo, lines.join(' | ')].filter(Boolean).join(': '));
        })
        .catch((error: unknown) => {
          const why = error instanceof Error ? error.message : String(error);
          const lines = error instanceof SweepFailed ? error.lines : [];
          this.failed.set(repo, { why, branch: otherCopy(lines) ?? '' });
          console.error(`Worktree sweep of ${repo} failed: ${why}`);
          this.ended(repo, lines);
        })
        .finally(() => this.running.delete(repo));
      this.running.set(repo, run);
      all.push(run);
    }
    return Promise.all(all).then(() => {
      const done = repos.flatMap((repo) => well.get(repo) ?? []);
      if (done.length) console.log(`Worktree sweep done. ${done.join(' | ')}`);
    });
  }

  /** Keeps what a sweep has for the owner, and says its lines when it has something; whether it ended well. */
  private ended(repo: string, lines: readonly string[]): boolean {
    const { db } = this.deps;
    const failed = this.failed.get(repo);
    const now = lines.flatMap(troublesIn);
    if (failed) now.push({ kind: 'failed', name: failed.branch, detail: failed.why });
    now.push(...this.unjudged(repo, lines, !failed));
    if (now.length) for (const line of lines) console.error(`Worktree sweep of ${repo}: ${line}`);
    const keep = db.prepare(
      'INSERT INTO sweep_notices(repo, kind, name, detail) VALUES(?, ?, ?, ?) ON CONFLICT DO UPDATE SET detail=excluded.detail',
    );
    for (const t of now) keep.run(repo, t.kind, t.name, t.detail);
    // A sweep that failed says nothing of what it did not come to: what was wrong there stays.
    if (!failed)
      for (const { kind, name } of db.prepare('SELECT kind, name FROM sweep_notices WHERE repo=?').all(repo))
        if (!now.some((t) => t.kind === kind && t.name === name))
          db.prepare('DELETE FROM sweep_notices WHERE repo=? AND kind=? AND name=?').run(repo, kind!, name!);
    return !now.length;
  }

  /** Worktrees that could not be judged some days in a row; a sweep that judged them all, to its end, ends the count. */
  private unjudged(repo: string, lines: readonly string[], whole: boolean): Trouble[] {
    const { db } = this.deps;
    const why = lines.map(notJudged).find((w) => w !== undefined);
    if (why === undefined) {
      if (whole) db.prepare('DELETE FROM sweep_unjudged WHERE repo=?').run(repo);
      return [];
    }
    const now = this.deps.now();
    const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / 86_400_000;
    db.prepare('INSERT INTO sweep_unjudged(repo, since) VALUES(?, ?) ON CONFLICT DO NOTHING').run(repo, today);
    const { since } = db.prepare('SELECT since FROM sweep_unjudged WHERE repo=?').get(repo) as { since: number };
    return today - since + 1 >= UNREACHED_NIGHTS ? [{ kind: 'unjudged', name: '', detail: why }] : [];
  }

  /** B-559-T02: one notice with what needs the owner and was not said yet, marked said now; none while a sweep runs. */
  due(language: DateLanguage): { message: string; undo: () => void } | undefined {
    if (this.running.size) return undefined;
    const { db } = this.deps;
    const rows = db
      .prepare('SELECT rowid AS id, repo, kind, name, detail FROM sweep_notices WHERE said=0 ORDER BY rowid')
      .all() as unknown as ({ id: number; repo: string } & Trouble)[];
    if (!rows.length) return undefined;
    const mark = (said: 0 | 1) => {
      for (const { id } of rows) db.prepare('UPDATE sweep_notices SET said=? WHERE rowid=?').run(said, id);
    };
    mark(1);
    const words = WORDS[language];
    const lines = rows.map(({ repo, kind, name, detail }) =>
      kind === 'failed' ? sentence(words.failed(repo, detail, name)) : `${words[kind](repo, detail, name)}.`,
    );
    return { message: [words.head, ...lines].join('\n'), undo: () => mark(0) };
  }

  /** Which repositories' last sweep failed and why, to end a queue's wait with; empty when none did. */
  why(language: DateLanguage): string {
    return [...this.failed].map(([repo, f]) => `; ${WORDS[language].failed(repo, f.why, f.branch)}`).join('');
  }
  /** The same as sentences, to end a notice with: they count as said. */
  sentences(language: DateLanguage): string {
    this.deps.db.prepare("UPDATE sweep_notices SET said=1 WHERE kind='failed'").run();
    return [...this.failed].map(([repo, f]) => ` ${sentence(WORDS[language].failed(repo, f.why, f.branch))}`).join('');
  }
}
