/** A GitHub, a database and a fake reader for src/review-jobs.ts. Neutral invented data. */
import { DatabaseSync } from 'node:sqlite';
import { PrReviews, type ReviewVerdict } from '../../src/pr-reviews.ts';
import { ReviewJobs, type ReviewJobsDeps } from '../../src/review-jobs.ts';
import type { ReviewTask } from '../../src/review-run.ts';
import { stepFiles } from './gh-prs.ts';

export const sha = (c: string) => c.repeat(40);
export const T0 = Date.parse('2030-01-08T09:00:00Z');

export interface FakePr {
  number: number;
  head: string;
  branch: string;
  files: string[];
  /** The old name of a file that moved, by its new one. */
  moved?: Record<string, string>;
  /** How many files GitHub says it changes, when it does not list them all. */
  changed?: number;
  draft?: boolean;
  /** Somebody made it a draft again on GitHub. */
  held?: boolean;
  fork?: boolean;
  base?: string;
  checks?: string | null;
  mergeable?: string;
  body?: string;
  author?: string;
  commits?: { oid: string; title?: string; message?: string; by?: string }[];
  /** The diff GitHub shows at each commit. */
  diffs?: Record<string, string>;
}

export function world(prs: FakePr[], more: Partial<ReviewJobsDeps> = {}) {
  const calls: string[][] = [];
  const comments: { pr: number; body: string }[] = [];
  const notices: string[] = [];
  const tasks: ReviewTask[] = [];
  /** The steps in the projects' backlogs, by `repo:ID` on the main branch and by `commit:ID` on a PR. */
  const steps: Record<string, object> = {};
  const state = {
    now: T0,
    down: false,
    answer: 'APPROVE' as ReviewVerdict['verdict'] | Error,
    /** Which of its calls GitHub does not answer. */
    refuse: (_call: string): boolean => false,
    /** The commit a head was branched from, when it is not the first one. */
    bases: {} as Record<string, string>,
    /** The commits GitHub cannot compare with the base: gone, without common history, or not known yet. */
    gone: [] as string[],
    /** The heads that change nothing since the commit before them: GitHub lists no file between the two. */
    empty: [] as string[],
  };
  const find = (n: string | undefined) => prs.find((p) => String(p.number) === n)!;
  const gh = async (args: string[]): Promise<string> => {
    calls.push(args);
    if (state.down || state.refuse(args[1] === 'graphql' ? 'graphql' : args.join(' '))) throw new Error('Command failed: gh');
    if (args[1] === 'graphql' && args.join(' ').includes('object(expression'))
      return stepFiles(args.join(' '), (ref, id) => steps[`${ref === 'main' ? 'alpha' : ref}:${id}`]);
    if (args[1] === 'graphql')
      return JSON.stringify({
        data: {
          repository: {
            pullRequests: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: prs.map((p) => {
                const commits = p.commits ?? [{ oid: p.head }];
                return {
                  number: p.number,
                  title: `PR ${p.number}`,
                  body: p.body ?? '',
                  isDraft: p.draft ?? false,
                  isCrossRepository: p.fork ?? false,
                  headRefOid: p.head,
                  headRefName: p.branch,
                  baseRefName: p.base ?? 'main',
                  changedFiles: p.changed ?? p.files.length,
                  mergeable: p.mergeable ?? 'MERGEABLE',
                  author: { login: p.author ?? 'voidbrain' },
                  commits: {
                    totalCount: commits.length,
                    nodes: commits.map((c) => ({
                      commit: {
                        oid: c.oid,
                        messageHeadline: c.title ?? 'A change',
                        message: c.message ?? c.title ?? 'A change',
                        committedDate: '2030-01-08T08:59:00Z',
                        author: { name: c.by ?? 'someone' },
                      },
                    })),
                  },
                  tip: {
                    nodes: [
                      { commit: { statusCheckRollup: p.checks === null ? null : { state: p.checks ?? 'SUCCESS' } } },
                    ],
                  },
                };
              }),
            },
          },
        },
      });
    if (args[0] === 'pr') {
      find(args[2]).draft = args.includes('--undo');
      return '';
    }
    const path = args.find((a) => a.startsWith('repos/')) ?? '';
    const events = /\/issues\/(\d+)\/events/.exec(path);
    if (events) return find(events[1]).held ? '1\n' : '';
    if (path.includes('/contents/.harness.json'))
      return JSON.stringify({ verification: { risk: ['src/gate.ts'], documentation: [] } });
    const step = /repos\/voidbrain\/([^/]+)\/contents\/docs\/work\/tasks\/([^.]+)\.json(?:\?ref=(.+))?$/.exec(path);
    if (step) {
      const kept = steps[`${step[3] && step[3] !== 'main' ? step[3] : step[1]}:${step[2]}`];
      if (!kept) throw Object.assign(new Error('Command failed: gh'), { stderr: 'gh: Not Found (HTTP 404)' });
      return JSON.stringify(kept);
    }
    const compared = /\/compare\/([^.]+)\.\.\.([0-9a-f]{40})$/.exec(path);
    if (compared && args.includes('.merge_base_commit.sha')) return `${state.bases[compared[2]!] ?? sha('0')}\n`;
    const listed = (p: FakePr) => p.files.map((f) => JSON.stringify([f, p.moved?.[f] ?? []].flat())).join('\n');
    const listing = args.some((a) => a.includes('.files'));
    if (compared && listing && state.empty.includes(compared[2]!)) return '';
    if (compared && args.includes('.files[].filename'))
      return prs.map((p) => p.files.join('\n')).find(Boolean) + '\n';
    if (compared && args.some((a) => a.includes('.previous_filename'))) return prs.map(listed).find(Boolean) + '\n';
    if (compared && state.gone.includes(compared[2]!))
      throw Object.assign(new Error('Command failed: gh'), { stderr: 'gh: Not Found (HTTP 404)' });
    if (compared) return prs.map((p) => p.diffs?.[compared[2]!]).find(Boolean) ?? 'diff --git a/x b/x\n+x\n';
    const pr = find(/\/pulls\/(\d+)/.exec(path)?.[1]);
    return path.includes('/files') ? listed(pr) : `${pr.head}\n`;
  };
  const db = new DatabaseSync(':memory:');
  const reviews = new PrReviews(db);
  const start = () =>
    new ReviewJobs({
      reviews,
      gh,
      comment: async (_repo, pr, body) => {
        if (state.refuse('comment')) throw new Error('gh ended with code 1');
        comments.push({ pr, body });
      },
      repos: () => [{ id: 'alpha', localPath: '/alpha' }],
      ranOn: () => [],
      read: async (_path, task) => {
        tasks.push(task);
        if (state.answer instanceof Error) throw state.answer;
        const findings =
          state.answer === 'CHANGES'
            ? [{ where: 'src/a.ts:3', what: 'It asks @someone twice.', blocking: true, security: false }]
            : [];
        return { verdict: state.answer, findings, tokens: 1000, usage: [] };
      },
      held: () => null,
      barred: () => null,
      notify: (m) => void notices.push(m),
      language: () => 'en',
      now: () => new Date(state.now),
      ...more,
    });
  const jobs = start();
  const look = async (j = jobs) => {
    await j.tick();
    await j.idle();
  };
  const row = (n: number) => reviews.of('alpha', n).at(-1);
  return { prs, calls, comments, notices, tasks, state, reviews, jobs, start, look, row, db, steps };
}

export const job = (n: number, more: Partial<FakePr> = {}): FakePr => ({
  number: n,
  head: sha('a'),
  branch: `coding/job-${n}`,
  files: ['src/a.ts'],
  draft: true,
  ...more,
});
