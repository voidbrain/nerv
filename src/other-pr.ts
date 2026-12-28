/** B-516-T02: whether another PR has the step of a finished queue job, asked just before the job's push. */
import { execFileSync } from 'node:child_process';
import { basename } from 'node:path';
import { repositoryGitEnv } from './coding-job-git-env.ts';
import { shippedSteps } from './queues.ts';

/** B-516-T02: the look for another PR of the step holds the nervous loop too, so it gives up soon. */
const OTHER_PR_TIMEOUT_MS = 10_000;

/** B-516-T02: whether a push's error says that another PR has the job's step (refuseStepInOtherPr): a retry says it again. */
export const inOtherPr = (error: string): boolean => /^PR #\d+ already has /.test(error);

/** The step a queue job's branch names (`coding/<id>-<8 hex>`), or undefined. */
export const branchStep = (branch: string) =>
  /^coding\/([a-z]+-\d+-t\d+)-[0-9a-f]{8}$/.exec(branch)?.[1]?.toUpperCase();

/**
 * B-516-T02: asks GitHub, just before a job's push, whether another PR has its step: open, or merged since the job
 * began (one the approved commit already holds was there at the start). A PR of records only does no step's work.
 * When GitHub does not answer the push goes on: a second PR costs less than a finished job that cannot be opened.
 * B-516-T12: no OR in a search (gh 2.82 sends it without brackets: half of it had no repository), and only own rows.
 */
export function refuseStepInOtherPr(repoPath: string, branch: string, head: string): void {
  const step = branchStep(branch);
  if (!step) return;
  type Listed = {
    number: number;
    url: string;
    title: string;
    state: string;
    headRefName: string;
    mergeCommit: { oid: string } | null;
    files: { path: string }[];
  };
  const repo = basename(repoPath);
  let prs: Listed[];
  try {
    const { GH_REPO: _repo, GH_HOST: _host, ...env } = repositoryGitEnv(repoPath);
    const list = (search: string) =>
      JSON.parse(
        execFileSync(
          'gh',
          [
            ...['pr', 'list', '--repo', `voidbrain/${repo}`, '--state', 'all', '--limit', '50', '--search', search],
            ...['--json', 'number,url,title,state,headRefName,mergeCommit,files'],
          ],
          {
            cwd: repoPath,
            stdio: ['ignore', 'pipe', 'pipe'],
            encoding: 'utf8',
            env,
            timeout: OTHER_PR_TIMEOUT_MS / 2, // two searches
          },
        ),
      ) as Listed[];
    const here = `https://github.com/voidbrain/${repo}/pull/`.toLowerCase();
    // A title by the record, since it may shorten its later IDs ("B-516-T01, T02"), or another job's branch of the step.
    prs = [...list(`"${step.replace(/-T\d+$/, '')}" in:title`), ...list(`head:coding/${step.toLowerCase()}-`)].filter(
      (p) => p.url.toLowerCase().startsWith(here),
    );
  } catch (e) {
    console.error(
      `${branch}: other PRs of ${step} not checked: ${e instanceof Error ? e.message.split('\n')[0] : String(e)}`,
    );
    return;
  }
  const atStart = (oid: string) => {
    try {
      execFileSync('git', ['merge-base', '--is-ancestor', oid, head], {
        cwd: repoPath,
        stdio: 'ignore',
        env: repositoryGitEnv(repoPath),
      });
      return true;
    } catch {
      return false; // not in the job's history, or a commit this repository does not have yet
    }
  };
  const other = prs.find(
    (p) =>
      p.headRefName !== branch &&
      (p.state === 'OPEN' || (p.state === 'MERGED' && !(p.mergeCommit && atStart(p.mergeCommit.oid)))) &&
      !(p.files.length && p.files.every((f) => /^docs\/(work|archive)\//.test(f.path))) &&
      shippedSteps(
        [`${repo}:${step}`],
        [{ repo, ref: `PR #${p.number}`, text: `${p.title}\n${p.headRefName.toUpperCase()}` }],
      ).size > 0,
  );
  if (other)
    throw new Error(
      `PR #${other.number} already has ${step} (${other.state === 'OPEN' ? 'open' : 'merged'}): nothing was pushed and no PR was opened. This job's work stays on ${branch}.`,
    );
}
