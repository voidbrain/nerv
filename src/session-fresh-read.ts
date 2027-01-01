/** F-256-T49: reads one Claude conversation's log on this Mac (~/.claude/projects/<folder>/<id>.jsonl) into advice. */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { adviseFresh, readSessionLog, type FreshAdvice, type SessionFacts } from './session-fresh.ts';

export interface FreshSettings {
  /** Claude's `projects` folder. */
  root: string;
  maxCompactions: number;
  finished: boolean;
  /** The installed Claude Code; empty when not known. */
  claudeVersion: string;
  /** Rules, skill and settings files: one changed after the conversation began is a reason. */
  watched: readonly string[];
}

const parsed = new Map<string, { mtimeMs: number; size: number; facts: SessionFacts }>();

const mtime = (path: string): number | undefined => {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return undefined;
  }
};

function logOf(root: string, id: string): string | undefined {
  try {
    for (const dir of readdirSync(root)) {
      const path = join(root, dir, `${id}.jsonl`);
      if (mtime(path) !== undefined) return path;
    }
  } catch {
    // No folder to read: the advice says it cannot read the log.
  }
  return undefined;
}

export function adviceForConversation(id: string, s: FreshSettings, now: number = Date.now()): FreshAdvice {
  const path = logOf(s.root, id);
  let facts = readSessionLog('');
  try {
    if (path) {
      // A log runs to many megabytes and the list is asked often: read it again only when it grew or changed.
      const { mtimeMs, size } = statSync(path);
      const kept = parsed.get(path);
      if (kept && kept.mtimeMs === mtimeMs && kept.size === size) facts = kept.facts;
      else {
        facts = readSessionLog(readFileSync(path, 'utf8'));
        parsed.set(path, { mtimeMs, size, facts });
      }
    }
  } catch {
    // An unreadable file is the same as none.
  }
  const began = facts.startedAt ? Date.parse(facts.startedAt) : NaN;
  const changedAfterStart = Number.isNaN(began)
    ? []
    : s.watched.filter((file) => (mtime(file) ?? 0) > began).map((file) => basename(file));
  return adviseFresh(
    facts,
    { maxCompactions: s.maxCompactions, finished: s.finished, claudeVersion: s.claudeVersion, changedAfterStart },
    now,
  );
}
