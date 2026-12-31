/**
 * F-256-T13, F-256-T24: the look for the solution itself, which no project's keeper sees: a repository of the owner that
 * is on no project list, and settings on this Mac that belong to no project. What the owner keeps outside on purpose
 * (src/outside-projects.ts) is no finding. An owner's yes with no step is each project's own finding
 * (src/unbuilt-approvals.ts). It says names only, each once, and changes nothing. Plain TypeScript.
 */
import type { DatabaseSync } from 'node:sqlite';
import { readdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { ROLES } from './keeper-roles.ts';
import type { OutsideProjects } from './outside-projects.ts';
import type { GhRun } from './released-prerequisites.ts';

export const LOOKED_FOR = ['repository', 'setting'] as const;
export type LookedFor = (typeof LOOKED_FOR)[number];
export interface Unowned {
  kind: LookedFor;
  name: string;
  since: string;
  told: string | null;
}
/** The names found, or why they could not be read. */
export type Names = { names: string[] } | { unread: string };

/** A repository nobody pushed to for this long is no work of today. */
const QUIET_MS = 180 * 86_400_000;

export function unlistedRepos(list: unknown, projects: readonly string[], now: Date): Names {
  if (!Array.isArray(list)) return { unread: 'GitHub answered something that is not a list of repositories.' };
  const known = new Set(projects.map((p) => p.toLowerCase()));
  const names: string[] = [];
  for (const r of list as { name?: unknown; pushedAt?: unknown; isArchived?: unknown; isFork?: unknown }[]) {
    const pushed = Date.parse(String(r?.pushedAt));
    if (typeof r?.name !== 'string' || Number.isNaN(pushed))
      return { unread: 'GitHub sent a repository without a name or a time.' };
    if (
      r.isArchived !== true &&
      r.isFork !== true &&
      now.getTime() - pushed < QUIET_MS &&
      !known.has(r.name.toLowerCase())
    )
      names.push(r.name);
  }
  return { names: names.sort() };
}

/** The owner's own programs that start with the Mac, as their files are named. */
const OWN_AGENT = /^(?:com|io)\.(?:voidbrain|nerv)\.(.+)\.plist$/;

export function unownedSettings(
  s: {
    /** The projects NERV may work in (config.json codingRepos). */
    allowed: readonly string[];
    /** The files in ~/Library/LaunchAgents. */
    agents: readonly string[];
    /** The assistant's own settings, which hold for every project (~/.claude/settings.json); null when there are none. */
    assistant: unknown;
  },
  projects: readonly string[],
): string[] {
  const names = s.allowed.filter((id) => !projects.includes(id)).map((id) => `config.json: ${id}`);
  for (const file of s.agents) {
    if (file === 'io.nerv.agent.plist' || !OWN_AGENT.test(file)) continue;
    const name = OWN_AGENT.exec(file)![1]!;
    if (!projects.some((p) => name === p || name.startsWith(`${p}-`))) names.push(file);
  }
  const { hooks } = (s.assistant ?? {}) as { hooks?: Record<string, unknown> };
  // One that runs a project's own file is that project's.
  const owned = (hook: unknown) =>
    projects.some((p) => new RegExp(`[/.]${p}(?:-app)?/`, 'i').test(JSON.stringify(hook)));
  for (const [event, hook] of Object.entries(hooks ?? {}))
    if (!owned(hook)) names.push(`~/.claude/settings.json: ${event}`);
  return names.sort();
}

/** Somebody looks at a setting only when the role that has it is carried out: an open role looks at nothing. */
const lookedAt = (settings: OutsideProjects['settings'], name: string) =>
  !!settings && Object.hasOwn(settings, name) && ROLES.some((r) => r.id === settings[name]!.who && r.by?.length);

/** What it reads of config.json. Not its `Config`: a page reads this file, and would take the whole service with it. */
interface SolutionSettings {
  codingRepos?: readonly { id: string }[];
  outsideProjects?: OutsideProjects;
}

export interface SolutionReaders {
  repositories(projects: readonly string[], now: Date): Promise<Names>;
  settings(projects: readonly string[]): Promise<Names>;
}
export function solutionReaders(gh: GhRun, config: () => SolutionSettings, home = homedir()): SolutionReaders {
  const failed = (e: unknown): Names => ({
    unread: (e instanceof Error ? e.message : String(e)).split('\n')[0]!.slice(0, 200),
  });
  const absent = (e: NodeJS.ErrnoException) => (e.code === 'ENOENT' ? null : Promise.reject(e));
  return {
    async repositories(projects, now) {
      try {
        const out = await gh([
          'repo',
          'list',
          'voidbrain',
          '--limit',
          '500',
          '--json',
          'name,pushedAt,isArchived,isFork',
        ]);
        // Left out on purpose, with its reason, is an outcome like being on the list.
        const left = Object.keys(config().outsideProjects?.repositories ?? {});
        return unlistedRepos(JSON.parse(out), [...projects, ...left], now);
      } catch (e) {
        return failed(e);
      }
    },
    async settings(projects) {
      try {
        const agents = (await readdir(join(home, 'Library', 'LaunchAgents')).catch(absent)) ?? [];
        const text = await readFile(join(home, '.claude', 'settings.json'), 'utf8').catch(absent);
        const assistant: unknown = text === null ? null : JSON.parse(text);
        const { codingRepos = [], outsideProjects } = config();
        const names = unownedSettings({ allowed: codingRepos.map((r) => r.id), agents, assistant }, projects);
        return { names: names.filter((name) => !lookedAt(outsideProjects?.settings, name)) };
      } catch (e) {
        return failed(e);
      }
    },
  };
}

export class SolutionLook {
  private readonly db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(`CREATE TABLE IF NOT EXISTS solution_unowned(kind TEXT NOT NULL,name TEXT NOT NULL,since TEXT NOT NULL,told TEXT,PRIMARY KEY(kind,name));
   CREATE TABLE IF NOT EXISTS solution_looks(kind TEXT PRIMARY KEY,at TEXT NOT NULL,unread TEXT);`);
  }
  /** Keeps what a look found; what could not be read keeps what was known. */
  keep(kind: LookedFor, read: Names, now: Date): void {
    const at = now.toISOString();
    this.db
      .prepare('INSERT OR REPLACE INTO solution_looks VALUES(?,?,?)')
      .run(kind, at, 'unread' in read ? read.unread : null);
    if ('unread' in read) return;
    this.db
      .prepare('DELETE FROM solution_unowned WHERE kind=? AND name NOT IN (SELECT value FROM json_each(?))')
      .run(kind, JSON.stringify(read.names));
    for (const name of read.names)
      this.db.prepare('INSERT OR IGNORE INTO solution_unowned VALUES(?,?,?,NULL)').run(kind, name, at);
  }
  /** When a kind was last looked for, and why it was not read; null before the first look. */
  looked(kind: LookedFor): { at: string; unread: string | null } | null {
    return (
      (this.db.prepare('SELECT at,unread FROM solution_looks WHERE kind=?').get(kind) as
        { at: string; unread: string | null } | undefined) ?? null
    );
  }
  found(): Unowned[] {
    return this.db.prepare('SELECT * FROM solution_unowned ORDER BY kind,name').all() as unknown as Unowned[];
  }
  told(rows: readonly Unowned[], now: Date): void {
    const mark = this.db.prepare('UPDATE solution_unowned SET told=? WHERE kind=? AND name=?');
    for (const r of rows) mark.run(now.toISOString(), r.kind, r.name);
  }
}
