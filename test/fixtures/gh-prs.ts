/**
 * A GitHub that knows a list of invented PRs, in the shape `gh pr list` gives them, and answers what src/review-gate.ts
 * asks of one. `files`, `commits` and `diffs` (the diff at each commit) say what a PR changes; it needs a review unless
 * its files say otherwise.
 */
export interface FakeGhPr {
  number: number;
  headRefOid: string;
  files?: string[];
  /** What GitHub shows of a file's change; a file without one here has a change it does not show. */
  patches?: Record<string, string>;
  commits?: { oid: string; title: string }[];
  diffs?: Record<string, string>;
  /** The steps in its project's backlog, on main. */
  steps?: Record<string, object>;
  /** The steps as a commit has them, where they differ from main's; null: gone. */
  stepsAt?: Record<string, Record<string, object | null>>;
  [field: string]: unknown;
}

/** GitHub's REST answers that src/landing-prs.ts reads; undefined for any other path. */
function restAnswer(prs: readonly FakeGhPr[], path: string): unknown {
  const at = path.split('?')[0]!.replace(/^repos\/[^/]+\/[^/]+\//, '');
  const repository = path.split('/').slice(1, 3).join('/');
  const whole = (p: FakeGhPr) => ({
    number: p.number,
    title: p.title ?? 'A change',
    state: String(p.state ?? 'OPEN').toLowerCase(),
    draft: p.isDraft === true,
    user: p.author ?? { login: 'voidbrain' },
    mergeable: p.mergeable !== 'CONFLICTING',
    mergeable_state: String(p.mergeStateStatus ?? 'CLEAN').toLowerCase(),
    changed_files: (p.files ?? ['src/a.ts']).length,
    head: {
      sha: p.headRefOid,
      ref: p.headRefName,
      repo: { full_name: p.isCrossRepository ? 'other/copy' : repository, owner: { login: repository.split('/')[0] } },
    },
    base: { ref: p.baseRefName ?? 'main' },
  });
  if (at === 'pulls') return prs.filter((p) => (p.state ?? 'OPEN') === 'OPEN').map(whole);
  const pull = prs.find((p) => at === `pulls/${p.number}` || at === `pulls/${p.number}/files`);
  if (pull) return at.endsWith('/files') ? (pull.files ?? ['src/a.ts']).map((filename) => ({ filename })) : whole(pull);
  const commit = prs.find((p) => at.startsWith(`commits/${p.headRefOid}/`));
  if (!commit) return undefined;
  if (at.endsWith('/status')) return { statuses: [] };
  const checks = (commit.statusCheckRollup ?? []) as { name: string; status: string; conclusion: string }[];
  const lower = (s?: string) => (s ?? '').toLowerCase();
  return {
    check_runs: checks.map((c) => ({ name: c.name, status: lower(c.status), conclusion: lower(c.conclusion) })),
  };
}

/** The files of the backlog asked for in one question, `m0: object(expression: "main:docs/…")`, each with its text. */
export function stepFiles(query: string, step: (ref: string, id: string) => object | null | undefined): string {
  const asked = [...query.matchAll(/(\w+): object\(expression: "([^":]+):docs\/work\/tasks\/([^"]+)\.json"\)/g)];
  const file = (kept: object | null | undefined) => (kept ? { text: JSON.stringify(kept) } : null);
  return JSON.stringify({
    data: { repository: Object.fromEntries(asked.map(([, key, ref, id]) => [key, file(step(ref!, id!))])) },
  });
}

export function ghAnswer(prs: readonly FakeGhPr[], args: readonly string[]): string {
  const all = args.join(' ');
  const rest = args.length === 2 && args[0] === 'api' ? restAnswer(prs, args[1]!) : undefined;
  if (rest !== undefined) return JSON.stringify(rest);
  if (args[1] === 'user') return 'voidbrain\n';
  if (args[1] === 'graphql' && all.includes('object(expression'))
    return stepFiles(all, (ref, id) => prs.map((p) => (p.stepsAt?.[ref]?.[id] !== undefined ? p.stepsAt[ref][id] : p.steps?.[id])).find(Boolean));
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
    const ref = /\?ref=([^ ]+)/.exec(all)?.[1] ?? '';
    const kept = prs.map((p) => p.stepsAt?.[ref]?.[step] ?? p.steps?.[step]).find(Boolean);
    if (!kept) throw Object.assign(new Error('Command failed: gh'), { stderr: 'gh: Not Found (HTTP 404)' });
    return JSON.stringify(kept);
  }
  const compared = /\/compare\/[^.]+\.\.\.([0-9a-f]{40})/.exec(all);
  if (compared) return prs.map((p) => p.diffs?.[compared[1]!]).find(Boolean) ?? 'diff --git a/x b/x\n+x\n';
  const pr = prs.find((p) => p.number === Number(/\/pulls\/(\d+)/.exec(all)?.[1]));
  if (!pr) throw new Error(`fake gh: unknown ${all}`);
  if (all.includes('/files') && all.includes('.patch'))
    return (pr.files ?? [])
      .filter((f) => f.startsWith('docs/work/tasks/'))
      .map((filename) => JSON.stringify({ filename, status: 'modified', patch: pr.patches?.[filename] ?? null }))
      .join('\n');
  return all.includes('/files') ? (pr.files ?? ['src/a.ts']).map((f) => JSON.stringify([f])).join('\n') : pr.headRefOid;
}

/** The end of a fake `gh` program with its arguments in `a`: what it answers of the PRs in a file. */
export const ghProgram = (prs: string) =>
  `import(${JSON.stringify(import.meta.url)}).then((gh) => process.stdout.write(gh.ghAnswer(JSON.parse(require('node:fs').readFileSync(${JSON.stringify(prs)}, 'utf8')), a)));`;
