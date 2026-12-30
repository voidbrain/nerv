/**
 * F-256-T50: the branches with finished work that is not on main, of a step that is still open: here or at the origin,
 * with no commit for seven days. A commit that came in again as another one has its title on main. A branch that an open
 * step of its own names in its acceptance is seen by whoever takes the step, and one with an open pull request is looked at there.
 * Plain TypeScript.
 */
import { openRepository, type GitFolder } from './git-panel.ts';
import type { Found, Reading } from './keeper.ts';

const STILL_MS = 7 * 24 * 60 * 60_000;
const STEP = /\b[BF]-\d{3,}-T\d{2,}\b/g;
const TASKS = 'docs/work/tasks/';
const lines = (text: string): string[] => text.split('\n').filter(Boolean);

/** `asked` are the branches of the open pull requests; undefined when GitHub did not say. */
export async function sideBranchReading(
  folders: readonly GitFolder[],
  project: string,
  asked: ReadonlySet<string> | undefined,
  now: Date,
): Promise<Reading> {
  const repo = folders.find((f) => f.repo.id === project)?.repo;
  if (!repo) return { unread: 'NERV does not know where this project is on this Mac.' };
  if (!asked) return { unread: 'GitHub did not say which pull requests are open.' };
  try {
    const { own } = await openRepository({
      id: repo.id,
      label: repo.id,
      path: repo.localPath,
      kind: 'primary',
      repo,
    });
    const main = `refs/remotes/origin/${repo.defaultBranch}`;
    const refs = await own([
      'for-each-ref',
      `--no-merged=${main}`,
      '--sort=-committerdate',
      '--format=%(committerdate:unix) %(objectname) %(refname)',
      'refs/heads',
      'refs/remotes/origin',
    ]);
    // The newest of a branch that is here and at the origin.
    const branches = new Map<string, { at: number; tip: string }>();
    for (const line of lines(refs)) {
      const [at, tip, ref] = line.split(' ') as [string, string, string];
      const name = ref.replace(/^refs\/(heads|remotes\/origin)\//, '');
      if (!branches.has(name)) branches.set(name, { at: Number(at) * 1000, tip });
    }
    const titles = new Set(lines(await own(['log', '--no-merges', '--format=%s', main])));
    const tasks = new Set(lines(await own(['ls-tree', '--name-only', main, '--', TASKS])));
    /** The words of each open step; null for one that is not open. */
    const open = new Map<string, string[] | null>();
    const wordsOf = async (step: string) => {
      const path = `${TASKS}${step}.json`;
      if (!open.has(step)) {
        const { status, acceptance = [] } = (
          tasks.has(path) ? JSON.parse(await own(['show', `${main}:${path}`])) : {}
        ) as { status?: string; acceptance?: string[] };
        const words = acceptance.flatMap((a) => a.split(/[^\w./-]+/)).map((w) => w.replace(/\.$/, ''));
        open.set(step, status === 'planned' || status === 'ready' ? words : null);
      }
      return open.get(step)!;
    };
    const found: Found[] = [];
    for (const [name, { at, tip }] of branches) {
      if (now.getTime() - at < STILL_MS || asked.has(name) || name === repo.defaultBranch) continue;
      const log = await own(['log', '--no-merges', '--name-only', '--format=%x00%s', `${main}..${tip}`]);
      const commits = log.split('\0').slice(1).map(lines);
      if (/^wip\b/i.test(commits[0]?.[0] ?? '')) continue;
      const named = commits
        .filter(([title = '', ...files]) => !titles.has(title) && files.some((f) => !f.startsWith('docs/')))
        .flatMap(([title = '']) => title.match(STEP) ?? []);
      const steps: string[] = [];
      let seen = false;
      for (const step of new Set(named)) {
        const words = await wordsOf(step);
        if (words) steps.push(step);
        seen ||= !!words?.includes(name);
      }
      if (!steps.length || seen) continue;
      found.push({
        subject: name,
        what: `Branch ${name} has work that is not on main, and its step is open: ${steps.sort().join(', ')}.`,
        clears: 'The work is on main, its open step names the branch, or the branch is gone.',
        since: new Date(at).toISOString(),
      });
    }
    return { found };
  } catch {
    return { unread: 'Git could not read the branches of this project.' };
  }
}
