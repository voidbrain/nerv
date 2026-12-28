/** F-174-T32: the routes that compare two versions of a project (docs/design/F-174-T32.md); they only read. */
import type { IncomingMessage } from 'node:http';
import type { AllowedCodingRepo } from './coding-job.ts';
import { redactOutput } from './coding-job-output.ts';
import { gitHistory, HISTORY_LIMITS, type GitHistory, type HistoryRequest } from './git-history.ts';
import {
  checkSides,
  compareFile,
  CompareError,
  compareSides,
  compareVersions,
  type CompareRequest,
  type CompareSides,
  type FileComparison,
  type VersionComparison,
} from './version-compare.ts';

export interface CompareApi {
  /** The projects that can be compared, by id. */
  projects(): string[];
  /** The branches and worktrees of one project, to choose two sides from. */
  sides(repo: string): Promise<CompareSides>;
  /** F-174-T08: the project's commits for its graph. */
  history(repo: string, request: HistoryRequest): Promise<GitHistory>;
  /** `after`: the list this follows by itself, because a side changed meanwhile. */
  versions(repo: string, request: CompareRequest, after?: string): Promise<VersionComparison>;
  file(repo: string, request: CompareRequest & { list: string; n: number }): Promise<FileComparison>;
}

/** How many lists can still be followed by a second comparison. */
const MAX_FOLLOWED = 100;

/**
 * Only the projects of the owner's configuration, by their id. The ledger keeps which sides, never a file's name or text;
 * a comparison and the one that follows it by itself are one entry.
 */
export function compareApi(
  repos: () => readonly AllowedCodingRepo[],
  ledger: (title: string) => Promise<(status: 'done' | 'failed') => Promise<unknown>>,
): CompareApi {
  const project = (id: string) => {
    const repo = repos().find((r) => r.id === id);
    if (!repo) throw new CompareError(404, 'NERV has no project with that id.');
    return repo;
  };
  /** Each recorded list with its sides, as others can have the same list, until a second comparison followed it. */
  const recorded = new Set<string>();
  return {
    projects: () => repos().map((r) => r.id),
    sides: async (repo) => compareSides(project(repo)),
    history: async (repo, request) => gitHistory(project(repo), request),
    versions: async (repo, request, after = '') => {
      const found = project(repo);
      checkSides(request);
      const title = `Compare ${repo}: ${request.from} with ${request.to} (${request.way})`;
      const key = (list: string) => JSON.stringify([list, repo, request.from, request.to, request.way]);
      const follows = recorded.delete(key(after));
      let finish: Awaited<ReturnType<typeof ledger>> | undefined;
      const started = async () => {
        if (!follows) finish = await ledger(redactOutput(title).slice(0, 500));
      };
      let status: 'done' | 'failed' = 'failed';
      try {
        const comparison = await compareVersions(found, request, { started });
        status = 'done';
        if (!follows) recorded.add(key(comparison.list));
        if (recorded.size > MAX_FOLLOWED) recorded.delete([...recorded][0]!);
        return comparison;
      } finally {
        await finish?.(status).catch(() => undefined);
      }
    },
    file: async (repo, request) => compareFile(project(repo), request),
  };
}

/** Exactly these names, each once. */
function asked<K extends string>(query: URLSearchParams, names: readonly K[]): Record<K, string> {
  if ([...query.keys()].length !== names.length || names.some((name) => query.getAll(name).length !== 1))
    throw new CompareError(400, names.length ? `Send ${names.join(', ')}, each once.` : 'This read takes no fields.');
  return Object.fromEntries(query) as Record<K, string>;
}
const LIST = /^[0-9a-f]{64}$/;
const SIDES = ['repo', 'from', 'to', 'way'] as const;
function twoSides({ from, to, way }: Record<(typeof SIDES)[number], string>): CompareRequest {
  if (way !== 'everything' && way !== 'since-split') throw new CompareError(400, 'way is everything or since-split.');
  return { from, to, way };
}

/** Answers a comparison's route; false when the request is for none of them. */
export async function handleCompareRoute(
  api: CompareApi | undefined,
  req: IncomingMessage,
  url: URL,
  reply: (status: number, value: unknown) => void,
): Promise<boolean> {
  const path = url.pathname;
  const query = url.searchParams;
  let answer: (compare: CompareApi) => unknown;
  if (req.method === 'GET' && path === '/api/coding/compare')
    answer = (compare) => {
      if (!query.has('after')) {
        const q = asked(query, SIDES);
        return compare.versions(q.repo, twoSides(q));
      }
      const q = asked(query, [...SIDES, 'after']);
      if (!LIST.test(q.after)) throw new CompareError(400, 'after comes from the list of files.');
      return compare.versions(q.repo, twoSides(q), q.after);
    };
  else if (req.method === 'GET' && path === '/api/coding/compare/file')
    answer = (compare) => {
      const q = asked(query, [...SIDES, 'list', 'n']);
      if (!LIST.test(q.list) || !/^\d{1,6}$/.test(q.n))
        throw new CompareError(400, 'list and n come from the list of files.');
      return compare.file(q.repo, { ...twoSides(q), list: q.list, n: Number(q.n) });
    };
  else if (req.method === 'GET' && path === '/api/coding/compare/projects')
    answer = (compare) => {
      asked(query, []);
      return { projects: compare.projects() };
    };
  else if (req.method === 'GET' && path === '/api/coding/compare/sides')
    answer = (compare) => compare.sides(asked(query, ['repo']).repo);
  else if (req.method === 'GET' && path === '/api/coding/compare/history')
    answer = (compare) => {
      const { repo, show, limit } = asked(query, ['repo', 'show', 'limit']);
      if (!HISTORY_LIMITS.some((n) => String(n) === limit))
        throw new CompareError(400, `limit is ${HISTORY_LIMITS.join(' or ')}.`);
      return compare.history(repo, { show, limit: Number(limit) });
    };
  else return false;
  try {
    if (api) reply(200, await answer(api));
    else reply(503, { error: 'Comparing versions is unavailable.' });
  } catch (e) {
    if (!(e instanceof CompareError)) throw e;
    reply(e.status, { error: e.message });
  }
  return true;
}
