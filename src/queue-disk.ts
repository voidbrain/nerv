/** B-440-T01, B-441-T14: what the queue supervisor does while the disk is low: it sweeps once and says it once. */
import type { NoticeLevel } from './notice-levels.ts';
import type { DateLanguage } from './dates.ts';
import type { Sweeps } from './queue-sweeps.ts';

/** B-440-T01: below this much free space (GB) the queues start nothing new. */
export const DISK_MIN_FREE_GB = 20;

interface Deps {
  freeGB?(): number;
  notify?: unknown;
  quiet?(now: Date): boolean;
  language(): DateLanguage;
}
interface Words {
  card(gb: string): string;
  still(gb: string): string;
  /** `undo` takes the mark back when the inbox refuses the notice. */
  say(message: string, level: NoticeLevel, undo: () => void): void;
}

export class DiskHold {
  private readonly deps: Deps;
  private readonly sweeps: Sweeps;
  private readonly words: Words;
  /** Whether the disk was low in the last pass (one notice per spell). */
  private low = false;
  /** Review of #1932: the low spell's notice was said (it waits for quiet hours to end). */
  private said = false;
  /** B-441-T14: the free GB after the sweep when it is still under the minimum, until said once. */
  private stillLow: number | null = null;
  private stillSaid = false;
  /** Review of #2024: counts low spells, so a sweep that ends in a later spell says nothing for it. */
  private spell = 0;
  constructor(deps: Deps, sweeps: Sweeps, words: Words) {
    this.deps = deps;
    this.sweeps = sweeps;
    this.words = words;
  }

  /**
   * B-440-T01: the free space when it is under the minimum, else null. The first pass of a low spell sweeps every
   * repository and says it once in the inbox; a pass with space back ends the spell. Review of #1932: the notice is
   * held while NERV is quiet, as the stuck card, and said at the first pass after if the disk is still low.
   */
  check(now: Date): number | null {
    const free = this.deps.freeGB?.();
    if (free === undefined || free >= DISK_MIN_FREE_GB) {
      this.low = false;
      this.said = false;
      return null;
    }
    if (!this.low) {
      this.low = true;
      this.stillLow = null;
      this.stillSaid = false;
      const spell = ++this.spell;
      // B-441-T14: once the sweeps end, one line in the queue log with what they freed; the notice says if still low.
      // Review of #2024: a sweep still running from an earlier spell is waited for, and only this spell's line is said.
      void this.sweeps
        .all()
        .then(() => {
          if (spell !== this.spell) return;
          const after = this.deps.freeGB?.();
          if (after === undefined) return;
          const freed = Math.max(0, after - free);
          console.log(
            `Worktree sweep on low disk: freed ${freed.toFixed(1)} GB, ${after.toFixed(1)} GB free` +
              (after < DISK_MIN_FREE_GB ? `, still under ${DISK_MIN_FREE_GB} GB.` : '.'),
          );
          if (after < DISK_MIN_FREE_GB && this.low) this.stillLow = after;
        })
        .catch((error: unknown) => {
          // Review of #2024: a failing free-space read after the sweep is logged; unhandled, it would end the service.
          console.error(`Worktree sweep on low disk: ${error instanceof Error ? error.message : String(error)}`);
        });
    }
    if (this.deps.notify && !this.deps.quiet?.(now)) {
      const still = this.stillLow !== null && !this.stillSaid;
      if (!this.said || still) {
        this.said = true;
        // F-249-T02: one message, one level: once the sweep is known not to be enough, only that is said, with the space free now.
        if (still) {
          this.stillSaid = true;
          const why = this.sweeps.sentences(this.deps.language());
          this.words.say(this.words.still(free.toFixed(1)) + why, 'important', () => (this.stillSaid = false));
        } else this.words.say(this.words.card(free.toFixed(1)), 'info', () => (this.said = false));
      }
    }
    return free;
  }
}
