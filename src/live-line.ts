/**
 * B-405-T03: the old page's LIVE line (live.js poll), which /full shows over its header under Eva: this base, the
 * others with their state, how many recent sorties, and when the page last read; or that a read failed. Italian and
 * English.
 */
import { basesOf, baseState, type BasesLanguage } from './bases-view.ts';

const WORDS = {
  en: {
    here: 'this base',
    alone: 'no other base on the Kaji line',
    others: (list: string) => `Kaji line: ${list}`,
    sorties: (n: number) => `${n} recent ${n === 1 ? 'sortie' : 'sorties'}`,
    read: (at: string) => `refreshed ${at}`,
    offline: 'SERVICE UNREACHABLE',
    delayed: 'REFRESH DELAYED',
    kept: (at: string) => `Showing the last available data${at && `, read ${at}`}; retrying automatically.`,
  },
  it: {
    here: 'questa base',
    alone: 'nessun’altra base sulla linea Kaji',
    others: (list: string) => `linea Kaji: ${list}`,
    sorties: (n: number) => (n === 1 ? '1 sortita recente' : `${n} sortite recenti`),
    read: (at: string) => `letta ${at}`,
    offline: 'SERVIZIO NON RAGGIUNTO',
    delayed: 'LETTURA IN RITARDO',
    kept: (at: string) => `Ci sono gli ultimi dati disponibili${at && `, letti ${at}`}; riprovo da sola.`,
  },
} as const;

export interface LiveLine {
  head: string;
  text: string;
}

export function liveLine(
  now: {
    /** GET /api/bases; anything but a list while it was not read. */
    bases: unknown;
    recent: number;
    /** When the page last read everything, in ms. */
    read: number | null;
    problem: { kind: 'offline' } | { kind: 'server'; message: string } | null;
  },
  language: BasesLanguage,
): LiveLine {
  const w = WORDS[language];
  const at = now.read === null ? '' : new Date(now.read).toTimeString().slice(0, 8);
  if (now.problem)
    return {
      head: `LIVE · ${now.problem.kind === 'offline' ? w.offline : w.delayed}`,
      text: [now.problem.kind === 'server' && now.problem.message.replace(/[.!\s]*$/, '.'), w.kept(at)]
        .filter(Boolean)
        .join(' '),
    };
  const bases = basesOf(now.bases).filter((b) => b.status !== 'revoked');
  const self = bases.find((b) => b.self);
  const others = bases.filter((b) => !b.self).map((b) => `${b.name} ${baseState(b, language)}`);
  return {
    head: `LIVE · ${self ? `${self.baseId} · ${self.name}` : w.here}`,
    text: [
      others.length ? w.others(others.join(', ')) : Array.isArray(now.bases) && w.alone,
      w.sorties(now.recent),
      at && w.read(at),
    ]
      .filter(Boolean)
      .join(' · '),
  };
}
