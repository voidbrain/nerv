/**
 * B-651-T05 (owner, 2026-12-30: "yes open draft without asking"): a finished job's push with files that the harness
 * lists goes out under its queue's standing approval when it opens the pull request as a draft. The draft becomes ready
 * and lands only on the approval of a model that did not build it (src/review-jobs.ts, src/review-gate.ts). Plain
 * TypeScript.
 */
import { alwaysAsks } from './coding-job.ts';
import type { GhRun } from './released-prerequisites.ts';
import { prReviewClass } from './review-class.ts';

const OWNER = 'voidbrain';

/**
 * Files that make a program fetch or run something, in any folder and any letter case, listed by the harness or not. A
 * new package needs the owner (docs/decisions/coding-jobs.md), and the rest starts code outside what a reader looks at
 * first. In doubt a kind is here. Not here: documents, `.editorconfig`, `.gitignore`, `.prettierignore`, and the
 * harness's own tools and their lists, which the owner's answer is about.
 */
const RUNS_SOMETHING: readonly RegExp[] = [
  // Packages: what is fetched, from where, and the scripts that run with it.
  /(^|\/)(package(-lock)?\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|pnpm-workspace\.yaml|\.pnpmfile\.[cm]?js|bun\.lockb?|bunfig\.toml|deno\.(jsonc?|lock))$/iu,
  /(^|\/)(requirements[^/]*\.txt|pyproject\.toml|setup\.(py|cfg)|(uv|poetry)\.lock|pipfile(\.lock)?|pip\.conf)$/iu,
  /(^|\/)(package\.(swift|resolved)|podfile(\.lock)?|gemfile(\.lock)?|cargo\.(toml|lock)|go\.(mod|sum)|brewfile)$/iu,
  // Settings that load code or plugins: every `.…rc` (`.npmrc`, `.yarnrc.yml`, `.prettierrc`, `.envrc`), every `….config.…`.
  /(^|\/)(\.[^/]*rc(\.[^/]*)?|[^/]*\.conf(ig)?\.([cm]?[jt]s|json)|(angular|project|nx|turbo|lerna)\.json)$/iu,
  /(^|\/)(makefile|justfile|dockerfile[^/]*|(docker-)?compose[^/]*\.ya?ml|\.tool-versions|\.?mise\.toml)$/iu,
  // Git: what else is fetched, what a diff does not show, and what runs at a commit.
  /(^|\/)(\.gitattributes|\.gitmodules|\.lfsconfig|\.gitconfig|lefthook\.ya?ml|\.pre-commit-config\.yaml)$/iu,
  /(^|\/)\.(husky|githooks)(\/|$)/iu,
  // Programs that an agent or an editor starts: servers, hooks, tasks, extensions.
  /(^|\/)(\.?mcp(-catalog)?\.json|opencode\.jsonc?)$/iu,
  /(^|\/)\.(claude|codex|gemini|qwen|opencode|cursor|vscode|idea|devcontainer|yarn)(\/|$)/iu,
];

/**
 * Whether these guarded files (`protectedPushFiles`), of all a push changes, are ones the harness only lists. The rest
 * asks: a changed workflow runs on GitHub at once, also from a draft; `.harness.json` says what is guarded and how a
 * change is read. So does a file whose change needs no strong reader, such as a record: its draft would become ready
 * with nobody's approval.
 */
const onlyListed = (guarded: readonly string[], files: readonly string[]): boolean =>
  !files.some((f) => alwaysAsks(f) || RUNS_SOMETHING.some((r) => r.test(f))) &&
  guarded.every((f) => ['design', 'security'].includes(prReviewClass([f])));

/**
 * Whether a push with these guarded files, of all these, goes out as a draft with no card: they are only listed ones, it
 * opens the pull request of a job's own branch, which has none open, and GitHub has drafts for the repository (every
 * public one; of another it is not certain). What GitHub does not answer asks.
 */
export async function draftCovers(
  gh: GhRun,
  repo: string,
  push: { branch: string; existingPrUrl?: string },
  guarded: readonly string[],
  files = guarded,
): Promise<boolean> {
  if (!onlyListed(guarded, files) || push.existingPrUrl !== undefined || !push.branch.startsWith('coding/'))
    return false;
  try {
    return await opensNew(gh, repo, push.branch);
  } catch {
    return false;
  }
}

async function opensNew(gh: GhRun, repo: string, branch: string): Promise<boolean> {
  if ((await gh(['api', `repos/${OWNER}/${repo}`, '--jq', '.visibility'])).trim() !== 'public') return false;
  const query = `state=open&head=${OWNER}:${encodeURIComponent(branch)}`;
  const open: unknown = JSON.parse(await gh(['api', `repos/${OWNER}/${repo}/pulls?${query}`]));
  return Array.isArray(open) && open.length === 0;
}
