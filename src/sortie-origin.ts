import type { DatabaseSync } from 'node:sqlite';

export type SortieOrigin = 'telegram' | 'terminal' | 'page' | 'panel' | 'brief' | `base:${string}`;

export interface SortieSource {
  /** B-405-T03: what its actions cost, in dollars, when the ledger has a cost. */
  spent?: number;
  /** F-130-T42: where the request came from, when that is known; never the chat's id. */
  origin?: SortieOrigin;
}

/** F-130-T42: the first request's channel, or the brief; the conversation's own id is left out. */
export function sortieOrigin(db: DatabaseSync, id: string, source: string): SortieOrigin | undefined {
  if (source === 'hyuga') return 'brief';
  const asked = db
    .prepare(
      "SELECT json_extract(payload,'$.conversation') AS conversation FROM events WHERE sortie_id=? AND kind='misato.request' ORDER BY sequence LIMIT 1",
    )
    .get(id) as { conversation: unknown } | undefined;
  const conversation = String(asked?.conversation ?? '');
  if (conversation.startsWith('telegram:')) return 'telegram';
  if (conversation.startsWith('panel:')) return 'panel';
  if (conversation === 'cli') return 'terminal';
  if (/^dashboard(:|$)/.test(conversation)) return 'page';
  if (conversation.startsWith('kaji:')) return `base:${conversation.slice(5).split('-').slice(0, 2).join('-')}`;
  return undefined;
}
