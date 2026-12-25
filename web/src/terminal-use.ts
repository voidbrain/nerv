/**
 * F-174-T05: what an agent's window says of its provider's use, from the header's reading: the shortest window that
 * still holds, or the limit once one is reached. Nothing when nobody reports it, when the reading is over, or when
 * readings of two accounts are mixed: none names its account, so the number could be the other one's.
 */
import { formatDate, nearWhen } from '../../src/dates.ts';
import type { UsageTone, UsageView } from '../../src/usage-allowance.ts';
import { messages } from './i18n.ts';

/** The provider of an agent whose name differs. */
const PROVIDER: Record<string, string> = { agy: 'antigravity' };
/** An older reading says its age. */
const FRESH_MINUTES = 15;

export interface AgentUse {
  label: string;
  used: number;
  tone: UsageTone;
  text: string;
  title: string;
}

/** "3 min", "2 h". */
export const spanText = (minutes: number): string =>
  minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h`;

export function agentUse(
  view: UsageView | null,
  agent: string | undefined,
  now: number,
  lang: keyof typeof messages,
): AgentUse | undefined {
  if (!agent || view?.state !== 'ready') return undefined;
  const p = view.providers.find((x) => x.provider === (PROVIDER[agent] ?? agent));
  if (!p || p.mixed) return undefined;
  const t = messages[lang];
  const reached = (label: string, resetsAt: string | null, title: string): AgentUse => ({
    label,
    used: 100,
    tone: 'danger',
    text: resetsAt
      ? `${t.tmLimit}, ${t.usResets.replace('{d}', nearWhen(Date.parse(resetsAt), now, lang))}`
      : t.tmLimit,
    title,
  });
  if (p.limitHit) {
    const { at, resetAt } = p.limitHit;
    return reached(t.usTitle, resetAt, t.usLimitHit.replace('{d}', nearWhen(Date.parse(at), now, lang)));
  }
  const holds = p.windows
    .filter((w) => !w.stale && (!w.resetsAt || Date.parse(w.resetsAt) > now))
    .sort((a, b) => (a.windowMinutes ?? Infinity) - (b.windowMinutes ?? Infinity));
  // The longest one used up is the one that holds the agent back.
  const w = holds.filter((x) => x.usedPercent >= 100).at(-1) ?? holds[0];
  if (!w) return undefined;
  const label =
    w.windowMinutes !== null && w.windowMinutes < 1440
      ? `${Math.round(w.windowMinutes / 60)} h`
      : w.letter === 'W'
        ? t.usWeek
        : w.letter === 'M'
          ? t.usMonth
          : w.bucket;
  if (w.usedPercent >= 100) return reached(label, w.resetsAt, `${label}: 100%`);
  const used = Math.round(w.usedPercent);
  const age = Math.floor((now - Date.parse(p.observedAt)) / 60_000);
  const text = `${label}: ${used}%${age >= FRESH_MINUTES ? `, ${t.tmAgo.replace('{time}', spanText(age))}` : ''}`;
  const title = w.resetsAt ? t.usResets.replace('{d}', formatDate(w.resetsAt, lang).full) : '';
  return { label, used, tone: w.tone, text, title };
}
