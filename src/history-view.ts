import type { CodingJobSummary } from './coding-job-output.ts';
import { formatDate, type DateLanguage } from './dates.ts';
import type { GitHistory } from './git-history.ts';
import type { OpenPrBranch } from './landing-zone.ts';

/** F-174-T08: a project's commits as 🧱 Bricks' Git graph draws them, with what works on a branch in its chip. */

const WORDS = {
  en: {
    running: 'job running',
    more: 'The newest {n} commits. There are older ones.',
    hidden: 'Names not shown, because of a secret or a sign NERV does not take: {n}.',
  },
  it: {
    running: 'job in corso',
    more: 'I {n} commit più recenti. Ce ne sono di più vecchi.',
    hidden: 'Nomi non mostrati, per un segreto o un segno che NERV non accetta: {n}.',
  },
};

export interface HistoryMarks {
  jobs: readonly Pick<CodingJobSummary, 'repoId' | 'worktreeJob' | 'state'>[];
  prs: readonly OpenPrBranch[];
}
/** A commit as `bx-git-graph` takes it. `head` is the branch of the open folder, `tag` a worktree without a branch. */
export interface GraphCommit {
  hash: string;
  parents: string[];
  subject: string;
  author: string;
  date: string;
  refs: { name: string; kind: 'branch' | 'tag' | 'head' }[];
  /** Every name on it, when the row has room for only some. */
  names: string[];
}

/** How many names a row holds; many merged branches can stand on one commit. */
const CHIPS = 3;

export function graphCommits(
  history: GitHistory,
  marks: HistoryMarks,
  /** The branch of the folder that is open. */
  open: string | null,
  language: DateLanguage,
  options: { now?: Date; timeZone?: string } = {},
): GraphCommit[] {
  const running = new Set(
    marks.jobs.flatMap((j) => (j.repoId === history.repo && j.state === 'running' ? [`coding/${j.worktreeJob}`] : [])),
  );
  const prs = marks.prs.filter((p) => p.repo === history.repo);
  return history.commits.map(({ at, refs: found, ...commit }) => {
    const { short, time } = formatDate(at, language, options);
    const names = new Set(found.map((r) => r.name));
    // The open folder's branch and those with something at work come first.
    const first: GraphCommit['refs'] = [];
    const rest = found.flatMap(({ name, kind }): GraphCommit['refs'] => {
      // A job's folder stands on its branch's commit: one chip says it.
      if (kind === 'worktree')
        return name.startsWith('job-') && names.has(name.replace('job-', 'coding/'))
          ? []
          : [{ name: `worktree ${name}`, kind: 'tag' }];
      const local = kind === 'branch';
      const said = [
        name,
        ...(local ? prs.filter((p) => p.branch === name).map((p) => `PR #${p.number}`) : []),
        ...(local && running.has(name) ? [WORDS[language].running] : []),
      ];
      const ref = { name: said.join(' · '), kind: local && name === open ? ('head' as const) : ('branch' as const) };
      if (said.length === 1 && ref.kind === 'branch') return [ref];
      first.push(ref);
      return [];
    });
    const refs = [...first, ...rest];
    const over = refs.length > CHIPS;
    return {
      ...commit,
      date: `${short} ${time}`,
      refs: over ? [...refs.slice(0, CHIPS), { name: `+${refs.length - CHIPS}`, kind: 'tag' }] : refs,
      names: over ? refs.map((r) => r.name) : [],
    };
  });
}

/** What a commit changed: the comparison of its first parent, or of nothing, with it. */
export function commitSides(
  history: GitHistory,
  hash: string | null,
): { repo: string; from: string; to: string } | null {
  const commit = history.commits.find((c) => c.hash === hash);
  if (!commit) return null;
  const parent = commit.parents[0];
  return { repo: history.repo, from: parent ? `commit:${parent}` : history.nothing, to: `commit:${commit.hash}` };
}

export function historyNotes({ commits, more, hidden }: GitHistory, language: DateLanguage): string[] {
  const words = WORDS[language];
  const number = (n: number) => new Intl.NumberFormat(language).format(n);
  return [
    ...(more ? [words.more.replace('{n}', number(commits.length))] : []),
    ...(hidden ? [words.hidden.replace('{n}', number(hidden))] : []),
  ];
}
