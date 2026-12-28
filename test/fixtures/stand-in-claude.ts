import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export interface Heard {
  pid: number;
  start?: string[];
  env?: Record<string, string>;
  cwd?: string;
  heard?: string;
  request?: { subtype?: string };
  end?: true;
}

/** F-154-T08: a folder with a stand-in for the claude program: how it behaves, and what it was given. */
export function standInClaude() {
  const folder = mkdtempSync(join(tmpdir(), 'nerv-stand-in-'));
  const bin = join(folder, 'claude.mjs');
  copyFileSync(new URL('./stand-in-claude.mjs', import.meta.url), bin);
  const log = (): Heard[] =>
    existsSync(join(folder, 'log.jsonl'))
      ? readFileSync(join(folder, 'log.jsonl'), 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((l) => JSON.parse(l) as Heard)
      : [];
  return {
    bin,
    folder,
    log,
    /** Only after the program ended: it writes here. */
    remove: () => rmSync(folder, { recursive: true, force: true }),
    behaves: (mode: object) => writeFileSync(join(folder, 'mode.json'), JSON.stringify(mode)),
    starts: () => log().filter((l) => l.start).length,
    heard: () => log().flatMap((l) => (l.heard === undefined ? [] : [l.heard])),
    /** The programs that started and did not end. */
    running: () => {
      const ended = new Set(log().flatMap((l) => (l.end ? [l.pid] : [])));
      return log().flatMap((l) => (l.start && !ended.has(l.pid) ? [l.pid] : []));
    },
  };
}
