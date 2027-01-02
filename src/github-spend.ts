/**
 * F-280-T01: who spends GitHub's hourly GraphQL limit. Every question is counted by who asked, its kind and its project.
 * `gh pr …` prints no headers, so a question counts with its known price; the answers that do carry headers say what
 * GitHub itself counts as spent, and the difference to the counted sum is the rest. The service, the nervous process, the
 * landers and the jobs are separate processes: each appends to one file. Plain TypeScript.
 */
import { appendFileSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { renameOver, withFileLock } from './config-lock.ts';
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
  /**
   * By each of GitHub's counts (they renew at different times): what it says was spent, what was counted from that
   * count's start to its last answer, the difference.
   */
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
  return a && ['pr', 'issue', 'repo', 'release', 'label', 'project'].includes(a)
    ? `${a} ${b ?? ''}`.trim()
    : (a ?? 'gh');
}

/** The project a question names (--repo, or a repos/ path), else ''. */
function projectOf(args: string[]): string {
  const i = args.findIndex((a) => a === '--repo' || a === '-R');
  if (i >= 0 && args[i + 1]) return args[i + 1]!;
  return /^repos\/([^/]+\/[^/]+)/.exec(args[1] ?? '')?.[1] ?? '';
}

/**
 * The known price in GraphQL points: `gh pr|issue|repo|label|project …`, `gh release list` and GraphQL questions cost at
 * least 1; REST, runs and the other release commands count none of it.
 */
function priceOf(kind: string): number {
  return /^(graphql$|release list$|(pr|issue|repo|label|project)( |$))/.test(kind) ? 1 : 0;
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

/** Counts one question of a caller that runs gh itself. */
export function countGh(who: string, args: string[]): void {
  new GithubSpend(spendFile(), Date.now, who).count(args);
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

  /** Appends under the file's lock, and cuts a grown file back to the last hour there, so no line is lost. */
  private append(line: Line): void {
    // A test run without a home of its own must not count into this Mac's file.
    if (process.env['NODE_TEST_CONTEXT'] && !process.env['NERV_HOME'] && this.file === spendFile()) return;
    const write = () => appendFileSync(this.file, `${JSON.stringify(line)}\n`, { mode: 0o600 });
    let written = false;
    try {
      withFileLock(`${this.file}.lock`, () => {
        write();
        written = true;
        if (statSync(this.file).size <= MAX_BYTES) return;
        const recent = this.lines().map((l) => `${JSON.stringify(l)}\n`);
        writeFileSync(`${this.file}.tmp`, recent.join(''), { mode: 0o600 });
        renameOver(`${this.file}.tmp`, this.file);
      });
    } catch {
      // counting never breaks a question; a line the lock kept out is still written
      try {
        if (!written) write();
      } catch {
        // no file to count in
      }
    }
  }

  /** One question asked now, with its known price. */
  count(args: string[], who: string = this.who): void {
    const kind = kindOf(args);
    this.append({ at: this.now(), who, kind, project: projectOf(args), points: priceOf(kind) });
  }

  private seen(answer: string): void {
    const seen = headersOf(answer);
    if (seen) this.append({ at: this.now(), ...seen });
  }

  /** gh that counts what it asks, under this counter's name (or `who`). */
  counted(gh: GhRun, who: string = this.who): GhRun {
    return async (args) => {
      this.count(args, who);
      try {
        const answer = await gh(args);
        this.seen(answer);
        return answer;
      } catch (e) {
        this.seen(String((e as { stdout?: unknown }).stdout ?? '')); // a refusal still prints its headers
        throw e;
      }
    };
  }

  /** The lines of the last hour. */
  private lines(): Line[] {
    let text: string;
    try {
      text = readFileSync(this.file, 'utf8');
    } catch {
      return [];
    }
    const since = this.now() - HOUR_MS;
    return text.split('\n').flatMap((l) => {
      try {
        const line = l ? (JSON.parse(l) as Line) : null;
        return line && line.at > since ? [line] : [];
      } catch {
        return [];
      }
    });
  }

  /** The last hour: each spender from the largest down, GitHub's counts against the counted sum, what is left. */
  report(): SpendReport {
    const lines = this.lines();
    const byWho = new Map<string, number>();
    const asked: { at: number; points: number }[] = [];
    const seen = new Map<number, { spent: number; left: number; at: number }>();
    for (const l of lines) {
      if ('who' in l) {
        if (!l.points) continue;
        byWho.set(l.who, (byWho.get(l.who) ?? 0) + l.points);
        asked.push(l);
      } else if (l.resetAt > this.now()) {
        const before = seen.get(l.resetAt);
        seen.set(l.resetAt, {
          spent: Math.max(before?.spent ?? 0, l.spent),
          left: Math.min(before?.left ?? Infinity, l.left),
          at: Math.max(before?.at ?? 0, l.at),
        });
      }
    }
    const counts = [...seen]
      .sort(([a], [b]) => a - b)
      .map(([resetAt, s]) => {
        const span = asked.filter((q) => q.at >= resetAt - HOUR_MS && q.at <= s.at);
        const counted = span.reduce((sum, q) => sum + q.points, 0);
        return { resetAt, spent: s.spent, counted, rest: Math.max(0, s.spent - counted) };
      });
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
