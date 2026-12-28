/**
 * B-516-T16: each repository's 30 newest PRs for the Landing zone, as `gh pr list --json` gives them, with GraphQL asked
 * only for what changed. One such list costs about 30 points of GitHub's hourly 5,000 (every commit's authors are in it),
 * and it was read again every 5 minutes for each repository. Plain TypeScript.
 */
import { refusedForLimit } from './github-limit.ts';
import { PR_VIEW_FIELDS } from './pr-state.ts';

export type RunGh = (args: string[]) => string | Promise<string>;
type Row = Record<string, unknown>;
/** What GitHub's REST list says of a PR: enough to know whether it changed. */
interface Look {
  number: number;
  open: boolean;
  merged: boolean;
  updated: string;
  head: string;
}

const LIST_FIELDS = `number,title,createdAt,mergedAt,updatedAt,${PR_VIEW_FIELDS}`;
const NEWEST = 30;
/** More changed PRs than this are read as one list. */
const MANY = 8;
const DAY_MS = 24 * 3_600_000;

/** GitHub's limit has no room for a background read, and nothing was read before. */
export class NoRoom extends Error {
  constructor() {
    super("GitHub's hourly request limit is nearly used up: the pull requests are read again when it renews");
  }
}

/**
 * F-241-T08: PRs with their comments, for the verdict that sent one back (src/queue-land.ts). Anyone may comment on a
 * public PR: when gh's answer is too large or too slow, it is asked again without them, so the zone still works.
 */
export async function readPrs(run: RunGh, args: string[]): Promise<string> {
  try {
    return await run([...args, '--json', `comments,commits,${LIST_FIELDS}`]);
  } catch (e) {
    const { code, killed } = e as { code?: unknown; killed?: unknown };
    if (code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' && killed !== true) throw e;
    return run([...args, '--json', LIST_FIELDS]);
  }
}

export class PrRows {
  private readonly run: RunGh;
  private readonly spare: () => Promise<boolean>;
  private readonly now: () => number;
  private readonly rows = new Map<string, Row[]>();
  /** The last look at each repository, with its ETag: GitHub answers an unchanged one with 304, which is not counted. */
  private readonly looks = new Map<string, { etag: string; look: Look[] }>();

  constructor(run: RunGh, spare: () => Promise<boolean>, now: () => number) {
    this.now = now;
    this.run = run;
    this.spare = spare;
  }

  /** The repository's rows, newest first; those of the last read while GitHub's limit has no room. */
  async read(repo: string): Promise<unknown> {
    const had = this.rows.get(repo);
    try {
      return await this.changed(repo, had);
    } catch (e) {
      if (had && refusedForLimit(e)) return had;
      throw e;
    }
  }

  private async changed(repo: string, had: Row[] | undefined): Promise<unknown> {
    const look = had && (await this.look(repo));
    if (!look) return this.list(repo, had);
    const byNumber = new Map(had.map((r) => [r.number, r]));
    const same = (l: Look) => {
      const row = byNumber.get(l.number);
      const state = l.open ? 'OPEN' : l.merged ? 'MERGED' : 'CLOSED';
      return row?.updatedAt === l.updated && row.headRefOid === l.head && row.state === state;
    };
    const changed = look.filter((l) => !same(l));
    // An open PR's checks, and whether it can merge, change without its time. It is read whole: that costs the same, and
    // a verdict given while it is read, or missing from a cut answer, is in the next read.
    const asked = look.filter((l) => l.open || changed.includes(l) || this.checksRun(l, byNumber.get(l.number)!));
    if (changed.length > MANY) return this.list(repo, had);
    if (asked.length && !(await this.spare())) return had;
    const read = new Map<number, Row>();
    for (const l of asked) {
      const args = ['pr', 'view', String(l.number), '--repo', `voidbrain/${repo}`];
      const row = JSON.parse(await readPrs(this.run, args)) as Row | null;
      if (row?.number !== l.number) throw new Error('gh answered something that is not a pull request');
      read.set(l.number, row);
    }
    const rows = look.map((l) => read.get(l.number) ?? byNumber.get(l.number)!);
    this.rows.set(repo, rows);
    return rows;
  }

  /** A PR merged or closed in the last day whose checks still ran when it was read: a train's last ones say how it ended. */
  private checksRun(l: Look, row: Row): boolean {
    if (this.now() - Date.parse(l.updated) > DAY_MS) return false;
    const checks = (Array.isArray(row.statusCheckRollup) ? row.statusCheckRollup : []) as Row[];
    return checks.some((c) => (c.status ? c.status !== 'COMPLETED' : c.state === 'PENDING' || c.state === 'EXPECTED'));
  }

  private async list(repo: string, had: Row[] | undefined): Promise<unknown> {
    if (!(await this.spare())) {
      if (had) return had;
      throw new NoRoom();
    }
    const args = ['pr', 'list', '--repo', `voidbrain/${repo}`, '--state', 'all', '--limit', String(NEWEST)];
    const list: unknown = JSON.parse(await readPrs(this.run, args));
    if (Array.isArray(list)) this.rows.set(repo, list as Row[]);
    return list;
  }

  /** Null when GitHub's answer cannot be read: the whole list is read then. */
  private async look(repo: string): Promise<Look[] | null> {
    const kept = this.looks.get(repo);
    const url = `repos/voidbrain/${repo}/pulls?state=all&per_page=${NEWEST}`;
    let answer: string;
    try {
      answer = await this.run(['api', '-i', url, ...(kept ? ['-H', `If-None-Match: ${kept.etag}`] : [])]);
    } catch (e) {
      if (refusedForLimit(e)) throw e; // REST's own limit: what is known stays
      // gh ends with 1 on a 304, which is the answer hoped for.
      return kept && /^HTTP\/\S+ 304\b/.test(String((e as { stdout?: unknown }).stdout ?? '')) ? kept.look : null;
    }
    try {
      const cut = /\r?\n\r?\n/.exec(answer)!;
      const etag = /^etag: *(\S.*?)\s*$/im.exec(answer.slice(0, cut.index))?.[1];
      const look = (JSON.parse(answer.slice(cut.index)) as Row[]).map((p) => ({
        number: p.number as number,
        open: p.state === 'open',
        merged: typeof p.merged_at === 'string',
        updated: String(p.updated_at),
        head: String((p.head as { sha?: unknown } | null)?.sha),
      }));
      if (look.some((l) => !Number.isInteger(l.number))) return null;
      if (etag) this.looks.set(repo, { etag, look });
      return look;
    } catch {
      return null;
    }
  }
}
