/**
 * A GitHub that knows a list of invented PRs, in the shape `gh pr list` gives them, and answers what src/review-gate.ts
 * asks of one. `files`, `commits` and `diffs` (the diff at each commit) say what a PR changes; it needs a review unless
 * its files say otherwise.
 */
export interface FakeGhPr {
  number: number;
  headRefOid: string;
  files?: string[];
  commits?: { oid: string; title: string }[];
  diffs?: Record<string, string>;
  /** The steps in its project's backlog, on main. */
  steps?: Record<string, object>;
  [field: string]: unknown;
}

export function ghAnswer(prs: readonly FakeGhPr[], args: readonly string[]): string {
  const all = args.join(' ');
  if (args[1] === 'user') return 'voidbrain\n';
  if (args[1] === 'graphql') {
    const pr = prs.find((p) => args.includes(`number=${p.number}`))!;
    const commits = pr.commits ?? [{ oid: pr.headRefOid, title: 'A change' }];
    const commit = (c: { oid: string; title: string }) => ({
      commit: { oid: c.oid, messageHeadline: c.title, message: c.title, committedDate: '2030-01-08T08:59:00Z' },
    });
    const pullRequest = {
      ...pr,
      title: pr.title ?? 'A change',
      body: pr.body ?? '',
      author: pr.author ?? { login: 'voidbrain' },
      changedFiles: (pr.files ?? ['src/a.ts']).length,
      commits: { totalCount: commits.length, nodes: commits.map(commit) },
      tip: { nodes: [{ commit: { statusCheckRollup: { state: 'SUCCESS' } } }] },
      comments: { nodes: pr.comments ?? [] },
    };
    return JSON.stringify({ data: { repository: { pullRequest } } });
  }
  if (all.includes('/contents/.harness.json'))
    return JSON.stringify({ verification: { risk: ['src/gate.ts'], documentation: ['docs/**'] } });
  const step = /\/tasks\/([^.]+)\.json/.exec(all)?.[1];
  if (step) {
    const kept = prs.map((p) => p.steps?.[step]).find(Boolean);
    if (!kept) throw Object.assign(new Error('Command failed: gh'), { stderr: 'gh: Not Found (HTTP 404)' });
    return JSON.stringify(kept);
  }
  const compared = /\/compare\/[^.]+\.\.\.([0-9a-f]{40})/.exec(all);
  if (compared) return prs.map((p) => p.diffs?.[compared[1]!]).find(Boolean) ?? 'diff --git a/x b/x\n+x\n';
  const pr = prs.find((p) => p.number === Number(/\/pulls\/(\d+)/.exec(all)?.[1]));
  if (!pr) throw new Error(`fake gh: unknown ${all}`);
  return all.includes('/files') ? (pr.files ?? ['src/a.ts']).map((f) => JSON.stringify([f])).join('\n') : pr.headRefOid;
}

/** The end of a fake `gh` program with its arguments in `a`: what it answers of the PRs in a file. */
export const ghProgram = (prs: string) =>
  `import(${JSON.stringify(import.meta.url)}).then((gh) => process.stdout.write(gh.ghAnswer(JSON.parse(require('node:fs').readFileSync(${JSON.stringify(prs)}, 'utf8')), a)));`;
