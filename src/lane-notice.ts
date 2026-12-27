/** What the owner reads of a lane that stopped or finished by itself (src/lanes.ts). Plain TypeScript. */
import { NO_CODING_ON_WINDOWS } from './coding-job.ts';
import type { Lane } from './lanes.ts';

/** Why a lane whose job was refused on Windows stops. */
export const WINDOWS_REASON = NO_CODING_ON_WINDOWS.replace('setup: ', '');

/** The reasons a lane stops by itself (`live()`, `ended()`, `cover()`, `refused()`), in Italian; any other reason stays as it is. */
const ITALIAN_REASONS: [RegExp, string][] = [
  [/^it expired$/, 'è scaduta'],
  [/^its job count \((\d+)\) is reached$/, 'ha raggiunto il numero di job ($1)'],
  [/^two failed jobs in a row \((.*)\)$/, 'due job falliti di fila ($1)'],
  [/^its cap is reached \((\S+) of (\S+), (\S+) left today\)$/, 'ha raggiunto il tetto ($1 di $2, $3 rimasti oggi)'],
  [new RegExp(`^${WINDOWS_REASON}$`), 'i job di codice girano su basi macOS e Linux, non Windows'],
  [/^its cap is reached \(the runner refused the job\)$/, 'ha raggiunto il tetto (il runner ha rifiutato il job)'],
];

/**
 * F-223-T10: the owner's notice for a lane that stopped or finished by itself, naming the steps it did not reach
 * (owner 2026-12-14, "1 yes": a job count below the step count leaves steps that never run).
 */
export function laneNotice(lane: Lane, language: 'en' | 'it'): string {
  const unreached = lane.refs
    .filter((r) => r.state === 'pending' || r.state === 'carded')
    .map((r) => `${r.repo}:${r.step}`);
  const it = language === 'it';
  if (lane.state === 'done')
    return it
      ? `La lane ${lane.id} è finita: ogni passo è partito e terminato.`
      : `Lane ${lane.id} is done: every step has started and ended.`;
  // A reason from cover() ends with its own full stop.
  const reason = (lane.stopReason ?? '').replace(/\.$/, '');
  const why = it ? ITALIAN_REASONS.reduce((r, [re, to]) => r.replace(re, to), reason) : reason;
  const rest = unreached.length
    ? it
      ? ` Passi non raggiunti: ${unreached.join(', ')}. Ripartono solo con una nuova lane o con la loro card.`
      : ` Not reached: ${unreached.join(', ')}. They run only in a new lane or with their own card.`
    : '';
  return it ? `La lane ${lane.id} si è fermata: ${why}.${rest}` : `Lane ${lane.id} stopped: ${why}.${rest}`;
}
