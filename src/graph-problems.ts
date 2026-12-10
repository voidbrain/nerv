/**
 * F-187-T01 (owner 2026-12-08: "this can be very big, put in expandable section"; "what am i supposed to do?"): the
 * work graph's problems (coordinator work_graph) grouped into one line per cause, each saying who acts. A repository
 * the index could not read is one line, with the references into it folded in; unknown references are one line per
 * repository they point into. Plain TypeScript, no I/O.
 */
import type { WorkGraphProblem } from './live-index.ts';

/** Who fixes it: an agent (or the index once its source is fixed); nothing for the owner. Unknown kinds say so. */
export type ProblemActor = 'agent' | 'unknown';

export interface ProblemGroup {
  kind: string;
  /** The repository, record or chain the line is about; empty for a kind NERV does not know. */
  subject: string;
  /** What is wrong in a few words: the file and reason, or the references. */
  detail: string;
  /** How many problems the line stands for; for an unreadable repository, the references into it it folds in. */
  count: number;
  who: ProblemActor;
}

const repoOf = (ref: string | undefined) => (ref && ref.includes(':') ? ref.slice(0, ref.indexOf(':')) : '');

export function groupProblems(problems: readonly WorkGraphProblem[]): ProblemGroup[] {
  const out: ProblemGroup[] = [];
  const unreadable = new Map<string, ProblemGroup>();
  for (const p of problems)
    if (p.kind === 'unreadable-repository' && p.repo) {
      const g = {
        kind: p.kind,
        subject: p.repo,
        detail: p.message.replace(`${p.repo}: `, ''),
        count: 0,
        who: 'agent' as const,
      };
      unreadable.set(p.repo, g);
      out.push(g);
    }
  const references = new Map<string, ProblemGroup>();
  for (const p of problems) {
    if (p.kind === 'unreadable-repository') continue;
    if (p.kind === 'unknown-reference') {
      const repo = repoOf(p.target);
      const folded = unreadable.get(repo);
      if (folded) {
        folded.count += 1;
        continue;
      }
      const g = references.get(repo);
      if (g) {
        // The first five references by name; the count says how many there are.
        if (g.count < 5) g.detail += `, ${p.target}`;
        else if (g.count === 5) g.detail += ', …';
        g.count += 1;
      } else {
        const next = { kind: p.kind, subject: repo, detail: p.target ?? '', count: 1, who: 'agent' as const };
        references.set(repo, next);
        out.push(next);
      }
    } else if (p.kind === 'unreadable-record')
      out.push({
        kind: p.kind,
        subject: p.target ?? '',
        detail: p.message.replace(`${p.target} could not be read: `, ''),
        count: 1,
        who: 'agent',
      });
    else if (p.kind === 'cycle')
      out.push({ kind: p.kind, subject: (p.nodes ?? []).join(' → '), detail: '', count: 1, who: 'agent' });
    else out.push({ kind: p.kind, subject: '', detail: p.message, count: 1, who: 'unknown' });
  }
  return out;
}
