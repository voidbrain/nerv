/**
 * B-653: the verdicts a running lander watches (F-191-T24). They were read whole every 30 seconds, two questions for each
 * PR, a third of GitHub's hourly GraphQL limit on 2026-12-31, though a PR hardly changes meanwhile. Now REST, which has a
 * limit of its own, says whether the PR changed, and only then is it read whole. This only stops a run early: just before
 * a merge the lander asks the gate itself (MERGE_CHECK_PATH), which reads GitHub each time. Plain TypeScript.
 */
import type { MayLand } from './may-land.ts';
import type { GhRun } from './released-prerequisites.ts';

/** Read whole this often even when nothing says that it changed: an edited comment does not have to change a PR's time. */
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
    if (had?.as === as && now - had.at < WHOLE_MS && had.at - Date.parse(updated) > SETTLED_MS) return had.said;
    this.kept.delete(key);
    const said = await this.deps.mayLand(repo, pr);
    this.kept.set(key, { at: now, as, said });
    return said;
  }
}
