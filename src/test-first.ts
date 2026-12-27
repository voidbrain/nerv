import { execFile } from 'node:child_process';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { besideJobsGitEnv, jobBranchCommits, type AllowedCodingRepo } from './coding-job.ts';

const execFileAsync = promisify(execFile);

/** B-476-T01: a test file: under a test folder, or named `*.test.*` / `*.spec.*`. */
const TEST_FILE = /(^|\/)(test|tests|__tests__)\/|\.(test|spec)\.[cm]?[jt]sx?$/;
/** B-476-T01: records and prose, which may go in either commit. */
const NOT_SOURCE = /^docs\/|\.md$/;
/** B-551-T01: the backlog's own files and the changelog, never a fix; a guide or another document can be one. */
const RECORD_FILE = /^docs\/(work|archive)\/|^docs\/BACKLOG\.md$|^changelog\/|(^|\/)CHANGELOG\.md$/;

/**
 * B-551-T01: whether a step's `resources` say its task is only a test (a flaky test made steady, a missing test
 * added): they name a test, and nothing but tests, records and generated files.
 */
export function isTestOnlyStep(resources: readonly string[]): boolean {
  return (
    resources.some((r) => TEST_FILE.test(r)) &&
    resources.every((r) => TEST_FILE.test(r) || RECORD_FILE.test(r) || r.startsWith('generated:'))
  );
}

/**
 * B-476-T01: why a job's branch does not commit its failing test before the fix, or null when it does. Some commit
 * before the first one that changes source must change a test (that commit changes no source, being before it).
 * B-551-T01: a branch that changes a test and otherwise only records holds no fix, so it is refused too, unless the
 * step is only a test (`testOnly`). A branch with no test and no source is not refused. Git runs in the repository's
 * own checkout, as jobBranchCommits does.
 */
export async function testFirstRefusal(
  repo: AllowedCodingRepo,
  branch: string,
  testOnly = false,
  signal: AbortSignal = AbortSignal.timeout(30_000),
): Promise<{ cause: 'test-first' | 'fix-missing'; reason: string } | null> {
  const { base, head } = await jobBranchCommits(repo, branch, signal);
  const env = besideJobsGitEnv(repo.localPath, { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '' });
  const run = async (args: string[]) =>
    (
      await execFileAsync('git', ['-C', resolve(repo.localPath), ...args], { encoding: 'utf8', env, signal })
    ).stdout.trim();
  const commits = (await run(['rev-list', '--reverse', `${base}..${head}`])).split('\n').filter(Boolean);
  let testSeen = false;
  let fixSeen = false;
  for (const sha of commits) {
    const files = (await run(['diff-tree', '-z', '-r', '--name-only', '--no-commit-id', sha]))
      .split('\0')
      .filter(Boolean);
    const source = files.some((f) => !TEST_FILE.test(f) && !NOT_SOURCE.test(f));
    if (source && !testSeen)
      return {
        cause: 'test-first',
        reason: `its commits do not put the failing test first: ${sha.slice(0, 8)} changes source with no earlier commit holding only the failing test. Commit the failing test alone first, then the fix.`,
      };
    if (files.some((f) => TEST_FILE.test(f))) testSeen = true;
    if (files.some((f) => !TEST_FILE.test(f) && !RECORD_FILE.test(f))) fixSeen = true;
  }
  if (testSeen && !fixSeen && !testOnly)
    return {
      cause: 'fix-missing',
      reason:
        'its branch holds only the failing test, the fix is missing. The fix is part of this step: commit the failing test alone first, then the fix.',
    };
  return null;
}
