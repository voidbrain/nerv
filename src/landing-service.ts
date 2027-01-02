/**
 * F-192-T06: the lander role in NERV's service: a pass over every project of the solution, on the active main base only
 * (src/landing-duty.ts does one project). F-191-T11: a push the owner approved counts for its repository and its default
 * branch, one under a queue grant while the grant holds. Plain TypeScript.
 */
import { inLanguage } from './notice-italian.ts';
import { approvedPushes } from './auto-land.ts';
import { readConfig } from './config.ts';
import { CoordinatorAuthorityError } from './coordinator-authority.ts';
import { ghAsync, type FlakeRerunner, type KnownFlakes } from './flaky-rerun.ts';
import { KeeperStore } from './keeper.ts';
import { ghPr } from './lander.ts';
import { heldHours } from './hours-doubts.ts';
import { LandingDuty } from './landing-duty.ts';
import { LandingPrs } from './landing-prs.ts';
import { LandingRounds } from './landing-rounds.ts';
import { parsePrState } from './pr-state.ts';
import { ghViewer, landFailure, outsideLander, readOpenPrList } from './queue-land.ts';
import { repairsOff } from './repair-day.ts';
import type { Store } from './store.ts';

type Host = Pick<
  Store,
  'db' | 'home' | 'lander' | 'queueGrantHolds' | 'assertActiveCoordinator' | 'reviewGate' | 'addBrief' | 'stopping'
>;

export class LandingService {
  private readonly host: Host;
  private readonly known: KnownFlakes;
  private readonly rerunner: FlakeRerunner;
  private readonly rounds: LandingRounds;
  private dutyValue?: LandingDuty;
  constructor(host: Host, known: KnownFlakes, rerunner: FlakeRerunner) {
    this.host = host;
    this.known = known;
    this.rerunner = rerunner;
    this.rounds = new LandingRounds(host.db);
  }

  private duty(): LandingDuty | undefined {
    const { host } = this;
    if (!host.lander) return undefined;
    return (this.dutyValue ??= new LandingDuty({
      lander: host.lander,
      rounds: this.rounds,
      prs: new LandingPrs((args) => ghAsync(args, 'lander')),
      mayLand: (repo, pr) => host.reviewGate.landing.mayLand(repo, pr),
      listed: readOpenPrList,
      held: (branch) => heldHours(branch, !!host.home && readConfig(host.home).autoEstimate !== false),
      outside: outsideLander,
      viewer: ghViewer,
      flakes: this.known.flakes,
      aggregates: Object.keys(this.known.aggregates),
      rerun: (target) => this.rerunner.rerun(target),
      repairs: () => !host.home || !repairsOff(host.db, readConfig(host.home)),
      tell: (message) => {
        const language = host.home && readConfig(host.home).language === 'it' ? 'it' : 'en';
        void host.addBrief(inLanguage(message, language), new Date(), undefined, { level: 'info' });
      },
    }));
  }

  /** A landing failed: whether the project keeper has it repaired now. */
  sendBack(target: { repo: string; pr: number; head: string; why: string }, job: string): boolean {
    return this.duty()?.back(target, job) === 'keeper';
  }

  private pushes(repo: string, base: string | undefined) {
    return approvedPushes(this.host.db).filter(
      (p) => p.repo === repo && p.base === base && this.host.queueGrantHolds(p.approvalId),
    );
  }

  async pass(): Promise<void> {
    const { host, rounds } = this;
    const duty = this.duty();
    if (!duty || !host.home) return;
    const config = readConfig(host.home);
    try {
      host.assertActiveCoordinator();
    } catch (e) {
      if (e instanceof CoordinatorAuthorityError) return; // only the active main lands
      throw e;
    }
    const repos = config.codingRepos ?? [];
    const without = new KeeperStore(host.db).projects().filter((p) => !repos.some((r) => r.id === p));
    rounds.only([...repos.map((r) => r.id), ...without]);
    const none = (repo: string, error: string) => {
      rounds.begin(repo);
      rounds.end(repo, { error });
    };
    for (const repo of without) none(repo, 'NERV has no copy of this project to land from (config codingRepos).');
    for (const { id: repo, defaultBranch: base } of repos) {
      if (config.autoLand === false) {
        none(repo, 'Automatic landing is off (config autoLand).');
        continue;
      }
      try {
        // Review of #2758: approved for the default branch and still going there; a PR moved to another base keeps its head.
        await duty.round({ repo, base }, this.pushes(repo, base));
      } catch (e) {
        if (host.stopping()) return;
        console.error(`Automatic landing did not read ${repo}'s PRs: ${landFailure(e)}.`);
      }
    }
    duty.tellRed();
  }

  /**
   * Review of #2758: why a PR automatic landing asked for may not land any more, read just before its lander starts: a
   * row may have waited for hours. The switch also stops a lander at work, one left by an earlier NERV too (src/lander.ts).
   */
  async refusal(repo: string, pr: number, head: string, closing: boolean): Promise<string | null> {
    const config = this.host.home ? readConfig(this.host.home) : undefined;
    if (!config || config.autoLand === false) return 'automatic landing is off';
    const base = config.codingRepos?.find((r) => r.id === repo)?.defaultBranch;
    const duty = this.duty();
    if (!base || !duty) return 'its approval no longer holds';
    if (closing || !this.pushes(repo, base).some((p) => p.pr === pr && p.heads.includes(head)))
      return duty.refusal({ repo, base }, pr, head, closing);
    const raw = await ghPr(repo, pr);
    const now = parsePrState(repo, pr, raw);
    if (now.base !== base) return `it goes to ${now.base || 'an unknown branch'}, not to ${base}`;
    return (raw as { reviewDecision?: unknown }).reviewDecision === 'CHANGES_REQUESTED' ? 'changes requested' : null;
  }
}
