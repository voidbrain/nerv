/** B-516-T14: Health's line for the `gh` binary NERV uses, warning when a newer one sits elsewhere. Plain TypeScript. */
import type { DateLanguage } from './dates.ts';
import type { HealthRow } from './health-view.ts';

interface GhEntry {
  version: string;
  folder: string;
}

const WORDS = {
  en: {
    label: 'GitHub CLI (gh)',
    newer: (used: GhEntry, newer: GhEntry) =>
      `${used.version} · ${used.folder} · newer ${newer.version} in ${newer.folder}`,
    hint: 'NERV keeps the first gh on its PATH so your GitHub sign-in stays yours. Update or remove the older copy if you want NERV to use the newer one.',
  },
  it: {
    label: 'GitHub CLI (gh)',
    newer: (used: GhEntry, newer: GhEntry) =>
      `${used.version} · ${used.folder} · più recente ${newer.version} in ${newer.folder}`,
    hint: "NERV usa il primo gh nel suo PATH per lasciare a te la scelta dell'accesso a GitHub. Aggiorna o rimuovi la copia più vecchia se vuoi che NERV usi quella più recente.",
  },
} satisfies Record<DateLanguage, unknown>;

function parseEntry(value: unknown): GhEntry | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const { version, folder } = value as { version?: unknown; folder?: unknown };
  return typeof version === 'string' && version && typeof folder === 'string' && folder ? { version, folder } : null;
}

/** `report` is the doctor's `gh`: absent or `used: null` leaves the row out as today. */
export function ghRow(report: unknown, language: DateLanguage): HealthRow[] {
  if (!report || typeof report !== 'object' || Array.isArray(report)) return [];
  const { used: rawUsed, newer: rawNewer } = report as { used?: unknown; newer?: unknown };
  const used = parseEntry(rawUsed);
  if (!used) return [];
  const newer = parseEntry(rawNewer);
  const w = WORDS[language];
  if (!newer) return [{ key: 'gh', label: w.label, tone: 'ok', text: `${used.version} · ${used.folder}` }];
  return [{ key: 'gh', label: w.label, tone: 'warn', text: w.newer(used, newer), hint: w.hint }];
}
