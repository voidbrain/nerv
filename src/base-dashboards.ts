/**
 * F-163-T01: the other bases' dashboard addresses as this base last heard them, first-hand in their signed heartbeats.
 * They are kept in the data home, so a base that restarts while the phone's own base is off still knows the page that
 * asks it (review of #2247). A base may announce only its own address, in this base's tailnet; an entry is bound to the
 * key it was heard under, and leaves with it. Plain TypeScript.
 */
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import type { BaseEntry } from './kaji.ts';
import { endpoint } from './kaji-link.ts';
import { plainHttpsOrigin } from './pairing-address.ts';
import type { TailnetNames } from './pairing-qr.ts';

export const BASE_DASHBOARDS_FILE = 'base-dashboards.json';

interface Kept {
  origin: string;
  publicKey: string;
}

/** The tailnet of a machine's name (`tail1234.ts.net` of `nerv-01.tail1234.ts.net`). */
const tailnetOf = (host: string) => /^[^.]+\.([^.]+\.ts\.net)$/.exec(host)?.[1];

/** Why `base` may not announce `origin`, or null. Without `names` (no Tailscale to ask) nothing can be checked. */
export function announceRefusal(
  origin: string,
  base: BaseEntry,
  own: string | undefined,
  names: TailnetNames | undefined,
): string | null {
  const host = new URL(origin).hostname;
  if (!names) return 'this base cannot ask Tailscale whose address it is';
  if (!tailnetOf(host) || tailnetOf(host) !== tailnetOf(names.self)) return 'it is not in this tailnet';
  if (origin === own || host === names.self) return 'it is this base';
  const line = endpoint(base.address).host;
  return host === line || names.addresses.get(host)?.includes(line) ? null : 'it is not its own';
}

export class BaseDashboards {
  private readonly file: string | undefined;
  private readonly kept = new Map<string, Kept>();

  constructor(file?: string) {
    this.file = file;
    if (!file) return;
    try {
      const saved = JSON.parse(readFileSync(file, 'utf8')) as Record<string, Partial<Kept> | null>;
      for (const [id, entry] of Object.entries(saved)) {
        const origin = plainHttpsOrigin(entry?.origin);
        if (origin && typeof entry?.publicKey === 'string') this.kept.set(id, { origin, publicKey: entry.publicKey });
      }
    } catch {
      // none kept yet, or a file that is no list: the bases say their addresses again
    }
  }

  get(baseId: string): string | undefined {
    return this.kept.get(baseId)?.origin;
  }

  origins(): string[] {
    return [...this.kept.values()].map((k) => k.origin);
  }

  /** Whether this address is already kept under the base's present key. */
  has(base: BaseEntry, origin: string): boolean {
    const now = this.kept.get(base.baseId);
    return now?.origin === origin && now.publicKey === base.publicKey;
  }

  keep(base: BaseEntry, origin: string): void {
    this.kept.set(base.baseId, { origin, publicKey: base.publicKey });
    this.save();
  }

  drop(baseId: string): void {
    if (this.kept.delete(baseId)) this.save();
  }

  /** Forgets every base that is not enrolled with the key its address was heard under. */
  prune(enrolled: readonly BaseEntry[]): void {
    const before = this.kept.size;
    for (const [id, k] of this.kept)
      if (!enrolled.some((b) => b.baseId === id && b.publicKey === k.publicKey)) this.kept.delete(id);
    if (this.kept.size !== before) this.save();
  }

  private save(): void {
    if (!this.file) return;
    // Written whole and renamed into place, private: a crash never leaves half a file.
    const temporary = `${this.file}.${process.pid}.tmp`;
    try {
      writeFileSync(temporary, JSON.stringify(Object.fromEntries(this.kept)), { mode: 0o600 });
      renameSync(temporary, this.file);
    } catch (e) {
      console.error(`${BASE_DASHBOARDS_FILE} was not saved: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}
