/**
 * F-280-T01: who spends GitHub's hourly GraphQL limit. Every question is counted by who asked, its kind and its project.
 * `gh pr …` prints no headers, so a question counts with its known price; the answers that do carry headers say what
 * GitHub itself counts as spent, and the difference to the counted sum is the rest. The service, the nervous process, the
 * landers and the jobs are separate processes: each appends to one file. Plain TypeScript.
 */
import { appendFileSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { GhRun } from './released-prerequisites.ts';

const HOUR_MS = 3_600_000;
/** The file is cut back to the last hour when it grows past this. */
const MAX_BYTES = 1_000_000;

/** What a line of the file holds: a question with its price, or what GitHub's headers said was spent. */
type Line =
  | { at: number; who: string; kind: string; project: string; points: number }
  | { at: number; resetAt: number; spent: number; left: number };

export interface SpendReport {
  /** Each spender of the last hour, the largest first. */
  spenders: { who: string; points: number }[];
  /** By each of GitHub's counts (they renew at different times): what it says was spent, what was counted, the difference. */
  counts: { resetAt: number; spent: number; counted: number; rest: number }[];
  /** The largest difference of the counts. */
  rest: number;
  /** What is left by the lower count, and when that count renews; null when no answer carried headers. */
  left: number | null;
  resetAt: number | null;
}

/** The kind of a gh question, from its arguments. */
export function kindOf(args: string[]): string {
  const [a, b] = args;
  if (a === 'api') return b === 'graphql' ? 'graphql' : 'rest';
  return a === 'pr' || a === 'issue' || a === 'repo' ? `${a} ${b ?? ''}`.trim() : (a ?? 'gh');
}

/** The project a question names (--repo, or a repos/ path), else ''. */
function projectOf(args: string[]): string {
  const i = args.findIndex((a) => a === '--repo' || a === '-R');
  if (i >= 0 && args[i + 1]) return args[i + 1]!;
  return /^repos\/([^/]+\/[^/]+)/.exec(args[1] ?? '')?.[1] ?? '';
}

/** The known price in GraphQL points: `gh pr …` and GraphQL questions cost at least 1; REST and runs cost none of it. */
function priceOf(kind: string): number {
  return kind === 'graphql' || kind.startsWith('pr') || kind.startsWith('issue') || kind.startsWith('repo') ? 1 : 0;
}

/** What an answer printed with `-i` says of GraphQL's limit; null without the headers. */
function headersOf(answer: string): { resetAt: number; spent: number; left: number } | null {
  const head = answer.split(/\r?\n\r?\n/, 1)[0]!;
  const header = (name: string) => new RegExp(`^x-ratelimit-${name}: *(\\S+)`, 'im').exec(head)?.[1];
  const [used, left, reset] = [
    Number(header('used') ?? NaN),
    Number(header('remaining') ?? NaN),
    Number(header('reset') ?? NaN),
  ];
  if (!Number.isFinite(used) || !Number.isFinite(left) || !Number.isFinite(reset)) return null;
  return (header('resource') ?? 'graphql') === 'graphql' ? { resetAt: reset * 1000, spent: used, left } : null;
}

/** NERV's own file; every process of this Mac appends to it. */
export function spendFile(): string {
  return join(process.env['NERV_HOME'] ?? join(homedir(), '.nerv'), 'github-spend.jsonl');
}

export class GithubSpend {
  private readonly file: string;
  private readonly now: () => number;
  private readonly who: string;

  constructor(file: string = spendFile(), now: () => number = Date.now, who = 'service') {
    this.file = file;
    this.now = now;
    this.who = who;
  }

  private append(line: Line): void {
    try {
      appendFileSync(this.file, `${JSON.stringify(line)}\n`, { mode: 0o600 });
    } catch {
      // counting never breaks a question
    }
  }

  /** gh that counts what it asks, under this counter's name (or `who`). */
  counted(gh: GhRun, who: string = this.who): GhRun {
    return async (args) => {
      const kind = kindOf(args);
      const at = this.now();
      this.append({ at, who, kind, project: projectOf(args), points: priceOf(kind) });
      const answer = await gh(args);
      const seen = headersOf(answer);
      if (seen) this.append({ at: this.now(), ...seen });
      return answer;
    };
  }

  private lines(): Line[] {
    let text: string;
    try {
      text = readFileSync(this.file, 'utf8');
    } catch {
      return [];
    }
    const since = this.now() - HOUR_MS;
    const lines = text.split('\n').flatMap((l) => {
      try {
        return l ? [JSON.parse(l) as Line] : [];
      } catch {
        return [];
      }
    });
    const recent = lines.filter((l) => l.at > since);
    try {
      if (statSync(this.file).size > MAX_BYTES)
        writeFileSync(this.file, recent.map((l) => `${JSON.stringify(l)}\n`).join(''), { mode: 0o600 });
    } catch {
      // cutting back is for the next read
    }
    return recent;
  }

  /** The last hour: each spender from the largest down, GitHub's counts against the counted sum, what is left. */
  report(): SpendReport {
    const lines = this.lines();
    const byWho = new Map<string, number>();
    let counted = 0;
    const seen = new Map<number, { spent: number; left: number }>();
    for (const l of lines) {
      if ('who' in l) {
        if (!l.points) continue;
        byWho.set(l.who, (byWho.get(l.who) ?? 0) + l.points);
        counted += l.points;
      } else if (l.resetAt > this.now()) {
        const before = seen.get(l.resetAt);
        seen.set(l.resetAt, {
          spent: Math.max(before?.spent ?? 0, l.spent),
          left: Math.min(before?.left ?? Infinity, l.left),
        });
      }
    }
    const counts = [...seen]
      .sort(([a], [b]) => a - b)
      .map(([resetAt, s]) => ({ resetAt, spent: s.spent, counted, rest: Math.max(0, s.spent - counted) }));
    const low = [...seen].sort(([, a], [, b]) => a.left - b.left)[0];
    return {
      spenders: [...byWho]
        .map(([who, points]) => ({ who, points }))
        .sort((a, b) => b.points - a.points || a.who.localeCompare(b.who)),
      counts,
      rest: Math.max(0, ...counts.map((c) => c.rest)),
      left: low ? low[1].left : null,
      resetAt: low ? low[0] : null,
    };
  }
}
