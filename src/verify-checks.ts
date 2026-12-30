/**
 * F-240-T05 (docs/decisions/verify-job.md): the verify job's two checks beyond the sweep's evidence rule, as pure
 * functions over what the caller read. Each returns the reason a step may not close, or null when it is clean.
 */
import type { SweepRun } from './queue-sweep.ts';

/**
 * Flake history: a CI run on the merge commit that needed a second attempt, or a flake record that is open against
 * the step, means green is not proof. Runs that could not be read are not taken for clean.
 */
export function flakeReason(
  runs: readonly SweepRun[] | string | null,
  openFlakeRecords: readonly string[],
): string | null {
  if (typeof runs === 'string') return `the CI runs could not be read for the flake history (${runs})`;
  if (runs?.some((r) => r.attempt > 1)) return 'CI on main was rerun, so the green result may be a flake';
  if (openFlakeRecords.length) return `a flake record is open against it (${openFlakeRecords.join(', ')})`;
  return null;
}

/**
 * Live wiring: each export the step added needs a caller in a non-test source file other than its own. `sources` are
 * the repository's non-test source files by path; a name counts as called when it appears as a word in another file.
 */
export function wiringReason(
  added: readonly { file: string; name: string }[],
  sources: ReadonlyMap<string, string>,
): string | null {
  const lonely = added.filter(({ file, name }) => {
    const word = new RegExp(`\\b${name.replace(/[$]/g, '\\$&')}\\b`);
    return ![...sources].some(([path, text]) => path !== file && word.test(text));
  });
  if (!lonely.length) return null;
  return `not wired: no non-test caller for ${lonely.map((l) => `${l.name} (${l.file})`).join(', ')}`;
}
