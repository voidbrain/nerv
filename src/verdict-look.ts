/**
 * B-653: the verdicts a running lander watches (F-191-T24). They were read whole every 30 seconds, two questions for each
 * PR, a third of GitHub's hourly GraphQL limit on 2026-12-31, though a PR hardly changes meanwhile. Now REST, which has a
 * limit of its own, says whether the PR or one of its comments changed, and only then is it read whole. One for each run:
 * nothing is kept from an earlier one, and whether a landing may start is always read whole (`LanderDeps.readVerdict`).
 * Until the lander asks again just before each merge (F-191-T26) nothing after this look sees a verdict taken back, so a
 * comment, NERV's own review and a new commit are seen at the next look; anything that does not move the PR's time (maybe
 * a formal review, a deleted comment) within five minutes. Plain TypeScript.
 */
import type { MayLand } from './may-land.ts';
import type { GhRun } from './released-prerequisites.ts';

/** Read whole this often even when nothing says that it changed. */
const WHOLE_MS = 5 * 60_000;
/** GitHub's times are whole seconds and its answers lag a little: a PR that changed so shortly before is read again. */
const SETTLED_MS = 60_000;

export interface VerdictLookDeps {
  gh: GhRun;
  mayLand(repo: string, pr: number): Promise<MayLand>;
  /** NERV's own reviews of the PR: one that ended may not be on GitHub yet. */
  reviews(repo: string, pr: number): unknown;
  now?(): number;
}

export class VerdictLook {
  private readonly deps: VerdictLookDeps;
  private readonly kept = new Map<string, { at: number; as: string; said: MayLand }>();
  constructor(deps: VerdictLookDeps) {
    this.deps = deps;
  }

  /** A GitHub that does not answer throws, as the gate does. */
  async read(repo: string, pr: number): Promise<MayLand> {
    const key = `${repo}#${pr}`;
    const now = (this.deps.now ?? Date.now)();
    const args = ['api', `repos/voidbrain/${repo}/pulls/${pr}`, '--jq', '[.updated_at, .state, .head.sha] | @json'];
    const look = (await this.deps.gh(args)).trim();
    const [updated] = JSON.parse(look) as [string];
    const as = `${look} ${JSON.stringify(this.deps.reviews(repo, pr))}`;
    const had = this.kept.get(key);
    const settled = had?.as === as && now - had.at < WHOLE_MS && had.at - Date.parse(updated) > SETTLED_MS;
    if (settled && !(await this.commented(repo, pr, had.at - SETTLED_MS))) return had.said;
    this.kept.delete(key);
    const said = await this.deps.mayLand(repo, pr);
    this.kept.set(key, { at: now, as, said });
    return said;
  }

  /** Whether a comment was written or edited since: an edited one does not have to change its PR's own time. */
  private async commented(repo: string, pr: number, since: number): Promise<boolean> {
    const url = `repos/voidbrain/${repo}/issues/${pr}/comments?per_page=1&since=${new Date(since).toISOString()}`;
    return (await this.deps.gh(['api', url, '--jq', 'length'])).trim() !== '0';
  }
}
