import { transaction } from './sqlite-transaction.ts';
import type { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
/**
 * Lilith, Terminal Dogma's semantic memory (F-022): facts about the owner, with provenance, editable and forgettable.
 * Every change is appended to fact_history, so an edit or a forget never loses where a fact came from. Recall is SQLite
 * FTS5 over active facts. Facts are local-only unless marked shareable, so they never reach a cloud model by default.
 */
const SPELLING_FIXES: Record<string, string> = {
  becuase: 'because',
  calender: 'calendar',
  choclate: 'chocolate',
  coffe: 'coffee',
  cookng: 'cooking',
  definately: 'definitely',
  excersize: 'exercise',
  favortie: 'favorite',
  favroite: 'favorite',
  frisbbe: 'frisbee',
  langauge: 'language',
  occured: 'occurred',
  progamming: 'programming',
  recieve: 'receive',
  restaraunt: 'restaurant',
  runing: 'running',
  seperate: 'separate',
  swiming: 'swimming',
  teh: 'the',
  tommorow: 'tomorrow',
  untill: 'until',
  wich: 'which',
};

/**
 * Proposes a conservative spelling clean-up for a fact without ever modifying the caller's text.
 * Returns null when no known typo is found or the text is unchanged.
 */
export function suggestSpellingFix(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  let changed = false;
  const fixed = trimmed.replace(/\b([A-Za-z]+)\b/g, (word) => {
    const replacement = SPELLING_FIXES[word.toLowerCase()];
    if (!replacement) return word;
    changed = true;
    if (word === word.toUpperCase()) return replacement.toUpperCase();
    if (word[0] === word[0]!.toUpperCase()) return replacement[0]!.toUpperCase() + replacement.slice(1);
    return replacement;
  });
  return changed && fixed !== trimmed ? fixed : null;
}

export const MEMORY_SCHEMA = `
 CREATE TABLE IF NOT EXISTS facts(id TEXT PRIMARY KEY, text TEXT NOT NULL, status TEXT NOT NULL, source TEXT NOT NULL, sortie_id TEXT, tainted INTEGER NOT NULL DEFAULT 0, shareable INTEGER NOT NULL DEFAULT 0, created TEXT NOT NULL, updated TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS fact_history(sequence INTEGER PRIMARY KEY AUTOINCREMENT, fact_id TEXT NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL, source TEXT NOT NULL, created TEXT NOT NULL);
 CREATE TRIGGER IF NOT EXISTS fact_history_no_update BEFORE UPDATE ON fact_history BEGIN SELECT RAISE(ABORT,'fact history is append-only'); END;
 CREATE TRIGGER IF NOT EXISTS fact_history_no_delete BEFORE DELETE ON fact_history BEGIN SELECT RAISE(ABORT,'fact history is append-only'); END;
 CREATE VIRTUAL TABLE IF NOT EXISTS facts_fts USING fts5(text, fact_id UNINDEXED);
 CREATE TABLE IF NOT EXISTS episodes(id TEXT PRIMARY KEY, since TEXT NOT NULL, until TEXT NOT NULL, summary TEXT NOT NULL, exchanges INTEGER NOT NULL, proposed INTEGER NOT NULL, created TEXT NOT NULL);
 CREATE VIRTUAL TABLE IF NOT EXISTS episodes_fts USING fts5(summary, episode_id UNINDEXED);`;
export interface Episode {
  id: string;
  since: string;
  until: string;
  summary: string;
  exchanges: number;
  proposed: number;
  created: string;
  tainted?: boolean;
  forgotten?: boolean;
  /** B-585-T05: the requests it was written from, which say where its text comes from; absent in an older summary. */
  requests?: string[];
}
type EpisodeRow = Omit<Episode, 'tainted' | 'forgotten' | 'requests'> & {
  tainted: number;
  forgotten: number;
  requests: string | null;
};
const toEpisode = ({ requests, ...e }: EpisodeRow): Episode => ({
  ...e,
  tainted: e.tainted === 1,
  forgotten: e.forgotten === 1,
  ...(requests ? { requests: JSON.parse(requests) as string[] } : {}),
});
/** `nerv memory episodes`: recallable episodes, then forgotten ones, whose ids memory restore-episode takes. */
export function formatEpisodes(recallable: Episode[], forgotten: Episode[]): string {
  const line = (e: Episode) =>
    `${e.id.slice(0, 8)}  ${e.until.slice(0, 16)}  ${e.tainted ? 'tainted' : 'trusted'}  ${e.exchanges} exchange(s), ${e.proposed} proposed  ${e.summary || '(nothing to consolidate)'}`;
  const listed = recallable.length
    ? recallable.map(line).join('\n')
    : forgotten.length
      ? 'No recallable episodes.'
      : 'No episodes yet.';
  return forgotten.length
    ? `${listed}\n\nForgotten (undo with memory restore-episode ID):\n${forgotten.map(line).join('\n')}`
    : listed;
}
export interface Fact {
  id: string;
  text: string;
  status: 'active' | 'forgotten';
  source: string;
  sortieId: string | null;
  tainted: boolean;
  shareable: boolean;
  created: string;
  updated: string;
}
const MAX_FACT_CHARS = 500;
/** The comparison form of a fact: case, spacing and a final full stop do not make a different fact. */
export const factKey = (text: string) =>
  text
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[.!]+$/, '')
    .toLowerCase();
const clean = (text: unknown) => {
  if (typeof text !== 'string' || !text.trim() || text.length > MAX_FACT_CHARS)
    throw new Error(`A fact is 1–${MAX_FACT_CHARS} characters.`);
  return text.trim().replace(/\s+/g, ' ');
};
type Row = {
  id: string;
  text: string;
  status: Fact['status'];
  source: string;
  sortie_id: string | null;
  tainted: number;
  shareable: number;
  created: string;
  updated: string;
};
const toFact = (r: Row): Fact => ({
  id: r.id,
  text: r.text,
  status: r.status,
  source: r.source,
  sortieId: r.sortie_id,
  tainted: r.tainted === 1,
  shareable: r.shareable === 1,
  created: r.created,
  updated: r.updated,
});
/** Words of three or more letters or digits, quoted, OR-ed: FTS5 syntax in user text can never become an operator. */
export function ftsQuery(text: string): string | undefined {
  const words = [...new Set(text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [])].slice(0, 12);
  return words.length ? words.map((w) => `"${w}"`).join(' OR ') : undefined;
}
export class Memory {
  readonly db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
    // B-444-T12: the look and the ALTERs are one write transaction (a second process cannot add a column between them).
    this.tx(() => {
      const episodeColumns = db.prepare('PRAGMA table_info(episodes)').all() as { name: string }[];
      if (!episodeColumns.some((c) => c.name === 'tainted'))
        db.exec('ALTER TABLE episodes ADD COLUMN tainted INTEGER NOT NULL DEFAULT 1');
      if (!episodeColumns.some((c) => c.name === 'forgotten'))
        db.exec('ALTER TABLE episodes ADD COLUMN forgotten INTEGER NOT NULL DEFAULT 0');
      if (!episodeColumns.some((c) => c.name === 'requests')) db.exec('ALTER TABLE episodes ADD COLUMN requests TEXT');
    });
    // Pre-provenance model-written facts may have come from any earlier untrusted context.
    this.tx(() => {
      db.exec('CREATE TABLE IF NOT EXISTS provenance_migrations(id TEXT PRIMARY KEY)');
      if (db.prepare("SELECT 1 FROM provenance_migrations WHERE id='memory-v1'").get()) return;
      db.exec(
        "INSERT INTO fact_history(fact_id,kind,text,source,created) SELECT id,'tainted',text,'legacy:unlabelled-context',strftime('%Y-%m-%dT%H:%M:%fZ','now') FROM facts WHERE source<>'owner' AND tainted=0; UPDATE facts SET tainted=1 WHERE source<>'owner'; INSERT INTO provenance_migrations VALUES('memory-v1')",
      );
    });
    // Summaries written before their index existed are indexed once (F-022: recall finds them too).
    // B-444-T12: one write transaction; tables another process created in between gave "vtable constructor failed".
    this.tx(() => {
      const indexed = (db.prepare('SELECT count(*) AS n FROM episodes_fts').get() as { n: number }).n;
      if (!indexed) db.exec('INSERT INTO episodes_fts(summary,episode_id) SELECT summary,id FROM episodes');
    });
  }
  private history(id: string, kind: string, text: string, source: string, now: string) {
    this.db
      .prepare('INSERT INTO fact_history(fact_id,kind,text,source,created) VALUES(?,?,?,?,?)')
      .run(id, kind, text, source, now);
  }
  private tx<T>(work: () => T): T {
    return transaction(this.db, work);
  }
  /** An active fact. Misato's proposals reach here only after the owner approved the memory.remember card. */
  add(
    text: unknown,
    source: 'owner' | 'misato',
    options: { sortieId?: string; tainted?: boolean; shareable?: boolean } = {},
    now = new Date(),
  ): Fact {
    const t = clean(text);
    const id = randomUUID();
    const at = now.toISOString();
    return this.tx(() => {
      const same = (this.db.prepare("SELECT * FROM facts WHERE status='active'").all() as Row[]).find(
        (r) => factKey(r.text) === factKey(t),
      );
      if (same) {
        if (options.tainted && same.tainted !== 1) {
          this.db.prepare('UPDATE facts SET tainted=1,updated=? WHERE id=?').run(at, same.id);
          this.history(same.id, 'tainted', t, source, at);
          same.tainted = 1;
        }
        return toFact(same);
      }
      this.db
        .prepare('INSERT INTO facts VALUES(?,?,?,?,?,?,?,?,?)')
        .run(
          id,
          t,
          'active',
          source,
          options.sortieId ?? null,
          options.tainted ? 1 : 0,
          options.shareable ? 1 : 0,
          at,
          at,
        );
      this.db.prepare('INSERT INTO facts_fts(text,fact_id) VALUES(?,?)').run(t, id);
      this.history(id, 'created', t, source, at);
      return toFact(this.db.prepare('SELECT * FROM facts WHERE id=?').get(id) as Row);
    });
  }
  edit(id: string, text: unknown, source: string, now = new Date()): Fact | undefined {
    const t = clean(text);
    const at = now.toISOString();
    return this.tx(() => {
      const row = this.db.prepare("SELECT * FROM facts WHERE id=? AND status='active'").get(id) as Row | undefined;
      if (!row) return undefined;
      this.db.prepare('UPDATE facts SET text=?,updated=? WHERE id=?').run(t, at, id);
      this.db.prepare('UPDATE facts_fts SET text=? WHERE fact_id=?').run(t, id);
      this.history(id, 'edited', t, source, at);
      return toFact(this.db.prepare('SELECT * FROM facts WHERE id=?').get(id) as Row);
    });
  }
  /** Forgotten facts leave recall and lists; their history stays as evidence. */
  forget(id: string, source: string, now = new Date()): boolean {
    const at = now.toISOString();
    return this.tx(() => {
      const row = this.db.prepare("SELECT text FROM facts WHERE id=? AND status='active'").get(id) as
        { text: string } | undefined;
      if (!row) return false;
      this.db.prepare("UPDATE facts SET status='forgotten',updated=? WHERE id=?").run(at, id);
      this.db.prepare('DELETE FROM facts_fts WHERE fact_id=?').run(id);
      this.history(id, 'forgotten', row.text, source, at);
      return true;
    });
  }
  /** Shareable facts may be offered to a cloud model; every fact starts local-only. The change is part of the history. */
  share(id: string, shareable: boolean, source: string, now = new Date()): Fact | undefined {
    const at = now.toISOString();
    return this.tx(() => {
      const row = this.db.prepare("SELECT * FROM facts WHERE id=? AND status='active'").get(id) as Row | undefined;
      if (!row) return undefined;
      if ((row.shareable === 1) !== shareable) {
        this.db.prepare('UPDATE facts SET shareable=?,updated=? WHERE id=?').run(shareable ? 1 : 0, at, id);
        this.history(id, shareable ? 'shared' : 'local-only', row.text, source, at);
      }
      return toFact(this.db.prepare('SELECT * FROM facts WHERE id=?').get(id) as Row);
    });
  }
  list(limit = 50): Fact[] {
    return (
      this.db
        .prepare("SELECT * FROM facts WHERE status='active' ORDER BY updated DESC LIMIT ?")
        .all(Math.min(Math.max(1, limit), 200)) as Row[]
    ).map(toFact);
  }
  /** Best matches first (BM25); falls back to bounded typo-tolerant matching while ranking exact matches first (F-044-T03). */
  recall(text: string, limit = 5): Fact[] {
    const capped = Math.min(Math.max(1, limit), 20);
    const q = ftsQuery(text);
    if (!q) return [];
    const exact = (
      this.db
        .prepare(
          "SELECT f.* FROM facts_fts JOIN facts f ON f.id=facts_fts.fact_id WHERE facts_fts MATCH ? AND f.status='active' ORDER BY bm25(facts_fts) LIMIT ?",
        )
        .all(q, capped) as Row[]
    ).map(toFact);
    if (exact.length >= capped) return exact;

    const queryTokens = tokenizeWords(text).filter((w) => w.length >= 4);
    if (queryTokens.length === 0) return exact;

    const seen = new Set(exact.map((f) => f.id));
    const candidates = (
      this.db.prepare("SELECT * FROM facts WHERE status='active' ORDER BY updated DESC LIMIT 200").all() as Row[]
    )
      .map(toFact)
      .filter((f) => !seen.has(f.id));

    const scored: Array<{ fact: Fact; hits: number; distance: number }> = [];
    for (const fact of candidates) {
      const factTokens = tokenizeWords(fact.text).filter((w) => w.length >= 4);
      if (factTokens.length === 0) continue;
      let hits = 0;
      let totalDist = 0;
      for (const qt of queryTokens) {
        const maxDist = qt.length >= 7 ? 2 : 1;
        let best = Infinity;
        for (const ft of factTokens) {
          if (Math.abs(qt.length - ft.length) > maxDist) continue;
          const d = levenshtein(qt, ft);
          if (d <= maxDist && d < best) best = d;
        }
        if (best <= maxDist) {
          hits += 1;
          totalDist += best;
        }
      }
      if (hits > 0) scored.push({ fact, hits, distance: totalDist });
    }
    scored.sort((a, b) => b.hits - a.hits || a.distance - b.distance);
    return [...exact, ...scored.slice(0, capped - exact.length).map((s) => s.fact)];
  }
  /** Instrumentality's summaries that match a request, best first (F-022): what was said and done on earlier days. */
  recallEpisodes(text: string, limit = 2): Episode[] {
    const q = ftsQuery(text);
    if (!q) return [];
    return (
      this.db
        .prepare(
          'SELECT e.* FROM episodes_fts JOIN episodes e ON e.id=episodes_fts.episode_id WHERE episodes_fts MATCH ? AND e.forgotten=0 ORDER BY bm25(episodes_fts) LIMIT ?',
        )
        .all(q, Math.min(Math.max(1, limit), 5)) as unknown as EpisodeRow[]
    ).map(toEpisode);
  }
  /** Instrumentality's summaries, newest first; the latest one's `until` is where the next consolidation starts. */
  episodes(limit = 10): Episode[] {
    return (
      this.db
        .prepare('SELECT * FROM episodes ORDER BY until DESC LIMIT ?')
        .all(Math.min(Math.max(1, limit), 100)) as unknown as EpisodeRow[]
    ).map(toEpisode);
  }
  /** The episodes recall can still bring back, newest first. */
  recallableEpisodes(limit = 10): Episode[] {
    return (
      this.db
        .prepare('SELECT * FROM episodes WHERE forgotten=0 ORDER BY until DESC LIMIT ?')
        .all(Math.min(Math.max(1, limit), 100)) as unknown as EpisodeRow[]
    ).map(toEpisode);
  }
  /** A forgotten episode is no longer recalled; it stays stored (the consolidation cursor) and in history, and can be restored. */
  forgetEpisode(id: string, source: string, now = new Date()): boolean {
    return this.setEpisodeForgotten(id, true, source, now);
  }
  restoreEpisode(id: string, source: string, now = new Date()): boolean {
    return this.setEpisodeForgotten(id, false, source, now);
  }
  private setEpisodeForgotten(id: string, forgotten: boolean, source: string, now: Date): boolean {
    const at = now.toISOString();
    return this.tx(() => {
      const row = this.db
        .prepare('SELECT summary FROM episodes WHERE id=? AND forgotten=?')
        .get(id, forgotten ? 0 : 1) as { summary: string } | undefined;
      if (!row) return false;
      this.db.prepare('UPDATE episodes SET forgotten=? WHERE id=?').run(forgotten ? 1 : 0, id);
      this.history(id, forgotten ? 'episode-forgotten' : 'episode-restored', row.summary, source, at);
      return true;
    });
  }
  /** `also`: the second summary of the same night (B-585-T05); both are stored, or neither. */
  saveEpisode(
    e: Omit<Episode, 'id' | 'created'>,
    now = new Date(),
    afterSave?: () => void,
    also?: Omit<Episode, 'id' | 'created'>,
  ): Episode {
    return this.tx(() => {
      const saved = this.insertEpisode(e, now);
      if (also) this.insertEpisode(also, now);
      afterSave?.();
      return saved;
    });
  }
  private insertEpisode(e: Omit<Episode, 'id' | 'created'>, now: Date): Episode {
    const id = randomUUID();
    this.db
      .prepare(
        'INSERT INTO episodes(id,since,until,summary,exchanges,proposed,created,tainted,requests) VALUES(?,?,?,?,?,?,?,?,?)',
      )
      .run(
        id,
        e.since,
        e.until,
        e.summary.slice(0, 1500),
        e.exchanges,
        e.proposed,
        now.toISOString(),
        e.tainted === false ? 0 : 1,
        e.requests ? JSON.stringify(e.requests) : null,
      );
    this.db.prepare('INSERT INTO episodes_fts(summary,episode_id) VALUES(?,?)').run(e.summary.slice(0, 1500), id);
    return { ...e, tainted: e.tainted !== false, id, created: now.toISOString() };
  }
  historyOf(id: string): { kind: string; text: string; source: string; created: string }[] {
    return this.db
      .prepare('SELECT kind,text,source,created FROM fact_history WHERE fact_id=? ORDER BY sequence')
      .all(id) as { kind: string; text: string; source: string; created: string }[];
  }
}

function tokenizeWords(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? [];
}

function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  const prev = Array.from({ length: n + 1 }, (_, j) => j);
  const curr = new Array<number>(n + 1).fill(0);
  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j]! + 1, curr[j - 1]! + 1, prev[j - 1]! + cost);
    }
    for (let j = 0; j <= n; j++) prev[j] = curr[j]!;
  }
  return prev[n]!;
}
