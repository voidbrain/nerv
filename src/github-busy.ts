import { ghLater, type GhRun } from './released-prerequisites.ts';

/** F-260-T01: the check jobs that wait on GitHub (not counted yet). */
export class WaitingChecks {
  constructor(_gh: GhRun = ghLater, _now: () => number = Date.now) {}
  async read(_repos: readonly string[]): Promise<number> {
    return 0;
  }
}
