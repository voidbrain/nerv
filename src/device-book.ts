import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { savePrivateJson } from './session-book.ts';

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** A paired device lapses after 90 days without use (owner decision 2026-11-23); each use moves the limit. */
export const DEVICE_IDLE_MS = 90 * 24 * HOUR;
/** Last use is written at most once an hour, so a busy device does not rewrite the file on every request. */
const USE_WRITE_MS = HOUR;
export const MAX_DEVICES = 10;
const NAME_MAX = 40;

export type DeviceInfo = {
  id: string;
  name: string;
  created: number;
  lastUse: number;
  expires: number;
  /** F-130-T59: of a signed-in browser: the address it signed in at. */
  address?: string;
};
/**
 * F-130-T59: of a signed-in browser: the part of its half that counts now, how often it was replaced, the ones just
 * before with when each was, and which cookie it goes with: hashes only. `kept`: the browser said that it keeps the
 * part that counts now, so the one before is over. `address`: where it signed in.
 */
type Turn = {
  now: string;
  count: number;
  past: [string, number][];
  cookie: string;
  kept?: boolean;
  address?: string;
};
type Device = { id: string; name: string; created: number; lastUse: number; turn?: Turn };
/** Tabs that ask at the same moment still hold the part that one of them just replaced. */
const TURN_OVERLAP_MS = MINUTE;
const MAX_PAST = 100;
const HASH = /^[a-f0-9]{64}$/;

function savedTurn(value: unknown): Turn | undefined {
  const t = value as Partial<Turn> | null | undefined;
  if (!t || typeof t !== 'object' || !Array.isArray(t.past) || !Number.isInteger(t.count)) return undefined;
  if (typeof t.now !== 'string' || !HASH.test(t.now) || typeof t.cookie !== 'string') return undefined;
  if (!t.past.every((p) => Array.isArray(p) && typeof p[0] === 'string' && Number.isFinite(p[1]))) return undefined;
  const address = typeof t.address === 'string' ? { address: t.address } : {};
  return { now: t.now, count: t.count!, past: t.past, cookie: t.cookie, kept: t.kept === true, ...address };
}

/** A device name as shown in Settings: trimmed, 1–40 characters, no control or invisible formatting characters. */
export function deviceName(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const name = value.normalize('NFC').trim();
  return name.length >= 1 && name.length <= NAME_MAX && !/[\p{Cc}\p{Cf}]/u.test(name) ? name : undefined;
}

/**
 * Paired devices (F-118): the installed phone app signs in once with a device credential instead of a 12-hour session.
 * Like the session book (B-113), the file keeps only the SHA-256 of each credential, bound to a fingerprint of the admin
 * token: a rotated token ends every device. Each device lapses after `idleMs` without use; a use slides the limit and is
 * written at most once an hour. Writes are best-effort (never throw); a revoke that cannot be written removes the file.
 * A device credential has dashboard-session powers; the server enforces that.
 * F-130-T59: a second book, with 30 days, holds the signed-in browsers (src/browser-sign-in.ts).
 */
export class DeviceBook {
  private readonly entries = new Map<string, Device>();
  private readonly token: () => string;
  private readonly file: string | undefined;
  private readonly idleMs: number;
  private readonly max: number;
  private readonly now: () => number;
  private readonly label: string;
  private boundTo: string;

  constructor(
    token: () => string,
    file?: string,
    options: { idleMs?: number; max?: number; now?: () => number; label?: string } = {},
  ) {
    this.token = token;
    this.file = file;
    this.idleMs = options.idleMs ?? DEVICE_IDLE_MS;
    this.max = options.max ?? MAX_DEVICES;
    this.label = options.label ?? 'Paired devices';
    this.now = options.now ?? Date.now;
    this.boundTo = sha256(token());
    if (!file || !existsSync(file)) return;
    try {
      const saved = JSON.parse(readFileSync(file, 'utf8')) as { version?: number; token?: string; devices?: unknown };
      const now = this.now();
      if (saved.version === 1 && saved.token === this.boundTo && Array.isArray(saved.devices)) {
        const valid: [string, Device][] = [];
        for (const item of saved.devices as unknown[]) {
          if (!Array.isArray(item) || item.length !== 2) continue;
          const [hash, d] = item as [unknown, Partial<Device> | null];
          if (typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash) || !d || typeof d !== 'object') continue;
          const name = deviceName(d.name);
          if (typeof d.id !== 'string' || !/^[a-f0-9]{16}$/.test(d.id) || !name) continue;
          if (!Number.isFinite(d.created) || !Number.isFinite(d.lastUse)) continue;
          // Never a use in the future (that would stretch the limit), never created after the last use.
          const lastUse = Math.min(d.lastUse!, now);
          if (now - lastUse >= this.idleMs) continue;
          const turn = savedTurn(d.turn);
          valid.push([
            hash,
            { id: d.id, name, created: Math.min(d.created!, lastUse), lastUse, ...(turn && { turn }) },
          ]);
        }
        // Never more than the cap: the most recently used win.
        valid.sort((a, b) => a[1].lastUse - b[1].lastUse);
        for (const [hash, d] of valid.slice(-this.max)) this.entries.set(hash, d);
      }
    } catch {
      /* an unreadable file starts empty; the next write replaces it */
    }
    this.save();
  }

  /** A rotated admin token ends every device, in memory and on disk. */
  private current(): Map<string, Device> {
    const fp = sha256(this.token());
    if (fp !== this.boundTo) {
      this.boundTo = fp;
      this.entries.clear();
      this.save(true);
    }
    return this.entries;
  }

  private save(revoking = false): boolean {
    if (!this.file) return true;
    return savePrivateJson(
      this.file,
      { version: 1, token: this.boundTo, devices: [...this.entries] },
      revoking,
      this.label,
    );
  }

  private dropLapsed(book: Map<string, Device>, now: number): void {
    let changed = false;
    for (const [hash, d] of book)
      if (now - d.lastUse >= this.idleMs) {
        book.delete(hash);
        changed = true;
      }
    if (changed) this.save();
  }

  /** `part`: of a signed-in browser, the first part that changes, and its `address`. Pairs a device; undefined when the name is invalid or the book is full (revoke one first). */
  pair(name: unknown, part?: string, address?: string): { id: string; name: string; credential: string } | undefined {
    const clean = deviceName(name);
    if (!clean) return undefined;
    const book = this.current();
    const now = this.now();
    this.dropLapsed(book, now);
    if (book.size >= this.max) return undefined;
    const credential = randomBytes(32).toString('hex');
    const id = randomBytes(8).toString('hex');
    const cookie = sha256(credential.slice(0, 32));
    const first = part === undefined ? {} : { turn: { now: sha256(part), count: 0, past: [], cookie, address } };
    book.set(sha256(credential), { id, name: clean, created: now, lastUse: now, ...first });
    this.save();
    return { id, name: clean, credential };
  }

  /** True when no device can pair until one is revoked or lapses. */
  full(): boolean {
    const book = this.current();
    this.dropLapsed(book, this.now());
    return book.size >= this.max;
  }

  /** True for a live device credential, without moving its limit (a stream's keep-alive check). */
  has(credential: string): boolean {
    if (!credential) return false;
    const d = this.current().get(sha256(credential));
    return !!d && this.now() - d.lastUse < this.idleMs;
  }

  /** Authenticates a request: true for a live device credential, and the use moves its 90-day limit. */
  use(credential: string): boolean {
    if (!credential) return false;
    const book = this.current();
    const hash = sha256(credential);
    const d = book.get(hash);
    if (!d) return false;
    const now = this.now();
    if (now - d.lastUse >= this.idleMs) {
      book.delete(hash);
      this.save();
      return false;
    }
    if (now - d.lastUse >= USE_WRITE_MS) {
      d.lastUse = now;
      this.save();
    }
    return true;
  }

  /** The paired devices, oldest first; never a credential or its hash. */
  list(): DeviceInfo[] {
    const book = this.current();
    this.dropLapsed(book, this.now());
    return [...book.values()]
      .sort((a, b) => a.created - b.created)
      .map(({ id, name, created, lastUse, turn }) => ({
        id,
        name,
        created,
        lastUse,
        expires: lastUse + this.idleMs,
        ...(turn?.address && { address: turn.address }),
      }));
  }

  /** The ID of a live device credential, so Settings can mark "this device"; undefined otherwise. */
  idOf(credential: string): string | undefined {
    if (!credential || !this.has(credential)) return undefined;
    return this.current().get(sha256(credential))?.id;
  }

  /**
   * F-130-T59: a browser shows the part of its half that changes, and names the next one. `turned`: the next one counts
   * from now on, also when this very request came before and its answer was lost. `same`: another tab replaced it a
   * moment ago, or `next` is missing. `old`: it was replaced longer ago. `wrong`: `next` is not one count further.
   * The part just before the one that counts is still good while that one was never shown and the browser did not say
   * that it keeps it: a browser that crashed may have lost it. Its `next` then takes the place of the lost one: `back`.
   */
  turn(credential: string, part: string, next?: string): 'turned' | 'back' | 'same' | 'old' | 'wrong' | undefined {
    const book = this.current();
    const d = this.has(credential) ? book.get(sha256(credential)) : undefined;
    if (!d?.turn) return undefined;
    const now = this.now();
    const { turn } = d;
    const hash = sha256(part);
    // A clock that was set back never makes the moment longer than it is.
    for (const p of turn.past) p[1] = Math.min(p[1], now);
    const isBefore = turn.past.at(-1)?.[0] === hash;
    if (hash !== turn.now) {
      if (next !== undefined && sha256(next) === turn.now && isBefore) return 'turned';
      if (turn.past.some(([h, at]) => h === hash && now - at < TURN_OVERLAP_MS)) return 'same';
      if (!isBefore || turn.kept) return 'old';
    }
    if (next === undefined) return 'same';
    const count = hash === turn.now ? turn.count + 1 : turn.count;
    if (parseInt(next.slice(0, 8), 16) !== count) return 'wrong';
    const before = { ...d };
    const past = turn.past.filter(([h, at]) => h !== hash && now - at < TURN_OVERLAP_MS);
    d.turn = { ...turn, now: sha256(next), count, past: [...past, [hash, now] as [string, number]].slice(-MAX_PAST) };
    d.turn.kept = false;
    d.lastUse = now;
    if (this.save()) return hash === turn.now ? 'turned' : 'back';
    // Not written: after a restart only the one before would count.
    Object.assign(d, before);
    return 'same';
  }

  /** F-130-T59: the browser keeps the part that counts now, so the one before it is over. Another part changes nothing. */
  keep(credential: string, part: string): void {
    const turn = this.has(credential) ? this.current().get(sha256(credential))?.turn : undefined;
    if (!turn || turn.now !== sha256(part) || turn.kept) return;
    turn.kept = true;
    this.save();
  }

  /** F-130-T59: the signed-in browser that holds this cookie. */
  idOfCookie(cookie: string): string | undefined {
    const hash = sha256(cookie);
    return [...this.current().values()].find((d) => d.turn?.cookie === hash)?.id;
  }

  /** Revokes one device by its ID; false when there is none. */
  revoke(id: string): boolean {
    const book = this.current();
    for (const [hash, d] of book)
      if (d.id === id) {
        book.delete(hash);
        this.save(true);
        return true;
      }
    return false;
  }
}

/**
 * F-118-T03: the device `nerv devices revoke NAME|ID` means: an exact ID, or a name compared without case. Several
 * devices with that name are refused with their IDs (the same kind of phone and app gives the same name).
 */
export function matchDevice<D extends { id: string; name: string }>(
  devices: readonly D[],
  query: string,
): { device: D } | { error: string } {
  const wanted = query.trim();
  const byId = devices.find((d) => d.id === wanted.toLowerCase());
  if (byId) return { device: byId };
  const named = devices.filter((d) => d.name.toLowerCase() === wanted.toLowerCase());
  if (named.length === 1) return { device: named[0]! };
  if (named.length > 1)
    return {
      error: `${named.length} devices are called ${named[0]!.name}: revoke one by its ID (${named.map((d) => d.id).join(', ')}).`,
    };
  return { error: `No paired device is called or has the ID ${wanted}: run nerv devices to see them.` };
}

/**
 * F-118-T03: `nerv devices`: one line per device with its name, ID, pairing day, last use and when it lapses; then the
 * signed-in browsers (F-130-T59).
 */
export function formatDevices(
  devices: readonly DeviceInfo[],
  now: number,
  browsers: readonly DeviceInfo[] = [],
): string {
  if (!devices.length && !browsers.length) return 'No paired devices. Pair a phone with: nerv open --phone';
  const day = (t: number) => new Date(t).toISOString().slice(0, 10);
  const ago = (t: number) => {
    const m = Math.max(0, Math.round((now - t) / 60_000));
    return m < 60 ? `${m} min ago` : m < 48 * 60 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`;
  };
  const lines = (list: readonly DeviceInfo[], since: string) =>
    list.map(
      (d) =>
        `  ${d.name} · ${d.id}${d.address ? ' · ' + d.address : ''} · ${since} ${day(d.created)} · last used ${ago(d.lastUse)} · lapses ${day(d.expires)}`,
    );
  const s = (n: number) => (n === 1 ? '' : 's');
  return [
    ...(devices.length
      ? [`${devices.length} paired device${s(devices.length)} (each lapses after 90 days unused):`]
      : []),
    ...lines(devices, 'paired'),
    ...(browsers.length
      ? [`${browsers.length} signed-in browser${s(browsers.length)} (each lapses after 30 days unused):`]
      : []),
    ...lines(browsers, 'signed in'),
    'Revoke one with: nerv devices revoke NAME (or its ID)',
  ].join('\n');
}

/** A pairing code is typed on a phone: 8 characters, shown XXXX-XXXX, without 0/O, 1/I. 32 symbols, 40 bits. */
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const PAIRING_CODE_TTL_MS = 5 * MINUTE;
/** F-118-T05 (owner 2026-11-24): a QR code also covers scanning, Add to Home Screen and typing it: 10 minutes. */
export const QR_PAIRING_CODE_TTL_MS = 10 * MINUTE;
const MAX_PENDING_CODES = 3;
/**
 * Failed attempts: 5 a minute per client; 20 a minute in all locks pairing for a minute, doubling up to an hour, back to a
 * minute after a quiet period as long as the last lockout.
 */
const CLIENT_FAILURES = 5;
const GLOBAL_FAILURES = 20;
const WINDOW_MS = MINUTE;
const LOCKOUT_MAX_MS = HOUR;
const MAX_CLIENTS = 1024;

export type PairingResult = 'ok' | 'invalid' | { retryAfterMs: number };

/**
 * One-use pairing codes (F-118), minted with the admin token or a dashboard session (Settings, F-118-T05), valid five
 * minutes, ten for a QR. Taking one compares in constant time against every pending code. Failures are limited per client and in all: behind a proxy (tailscale
 * serve) every client looks the same, so the global lockout is what bounds guessing.
 */
export class PairingCodes {
  private readonly codes = new Map<string, number>();
  private readonly clients = new Map<string, number[]>();
  private failures: number[] = [];
  private lockedUntil = 0;
  private level = 0;
  private lastLockMs = 0;
  private lastFailure = 0;
  private readonly ttlMs: number;
  private readonly now: () => number;
  private readonly token: (() => string) | undefined;
  private boundTo: string | undefined;

  /** With `token`, pending codes are bound to its fingerprint: a rotated admin token ends them (review of PR #700). */
  constructor(options: { ttlMs?: number; now?: () => number; token?: () => string } = {}) {
    this.ttlMs = options.ttlMs ?? PAIRING_CODE_TTL_MS;
    this.now = options.now ?? Date.now;
    this.token = options.token;
    this.boundTo = options.token && sha256(options.token());
  }

  private prune(now: number): void {
    if (this.token) {
      const fp = sha256(this.token());
      if (fp !== this.boundTo) {
        this.boundTo = fp;
        this.codes.clear();
      }
    }
    // After a quiet period as long as the last lockout (no lockout, no failure), the next one starts from a minute again.
    if (this.level && now - Math.max(this.lockedUntil, this.lastFailure) >= this.lastLockMs) this.level = 0;
    for (const [code, expires] of this.codes) if (expires <= now) this.codes.delete(code);
    for (const [client, times] of this.clients) {
      const recent = times.filter((t) => now - t < WINDOW_MS);
      if (recent.length) this.clients.set(client, recent);
      else this.clients.delete(client);
    }
    this.failures = this.failures.filter((t) => now - t < WINDOW_MS);
  }

  /** A new code, or undefined while three are unused. `ttlMs` overrides the default (a QR's). */
  mint(ttlMs = this.ttlMs): { code: string; expiresInMs: number; expiresAt: number } | undefined {
    const now = this.now();
    this.prune(now);
    if (this.codes.size >= MAX_PENDING_CODES) return undefined;
    let raw: string;
    do raw = [...randomBytes(8)].map((b) => ALPHABET[b & 31]).join('');
    while (this.codes.has(raw));
    this.codes.set(raw, now + ttlMs);
    return { code: `${raw.slice(0, 4)}-${raw.slice(4)}`, expiresInMs: ttlMs, expiresAt: now + ttlMs };
  }

  /** Swaps a typed code once. Case, spaces and the hyphen do not matter. */
  take(input: string, client: string): PairingResult {
    const now = this.now();
    this.prune(now);
    const wait = this.wait(client, now);
    if (wait) return { retryAfterMs: wait };
    const cleaned = input.toUpperCase().replace(/[\s-]/g, '');
    // Always 8 ASCII bytes, so every comparison takes the same time; a malformed input matches nothing.
    const typed = Buffer.from(/^[A-Z0-9]{8}$/.test(cleaned) ? cleaned : '????????');
    let found: string | undefined;
    for (const code of this.codes.keys()) if (timingSafeEqual(Buffer.from(code), typed) && !found) found = code;
    if (found !== undefined) {
      this.codes.delete(found);
      this.level = 0;
      return 'ok';
    }
    this.count(client, now);
    return 'invalid';
  }

  /** A failure elsewhere that counts here too (F-130-T59): how long this client must wait, or 0. */
  failed(client: string): number {
    const now = this.now();
    this.prune(now);
    const wait = this.wait(client, now);
    if (!wait) this.count(client, now);
    return wait;
  }

  private wait(client: string, now: number): number {
    if (now < this.lockedUntil) return this.lockedUntil - now;
    const mine = this.clients.get(client) ?? [];
    return mine.length >= CLIENT_FAILURES ? mine[0]! + WINDOW_MS - now : 0;
  }

  private count(client: string, now: number): void {
    if (!this.clients.has(client) && this.clients.size >= MAX_CLIENTS)
      this.clients.delete(this.clients.keys().next().value!);
    this.clients.set(client, [...(this.clients.get(client) ?? []), now]);
    this.failures.push(now);
    this.lastFailure = now;
    if (this.failures.length >= GLOBAL_FAILURES) {
      this.lastLockMs = Math.min(WINDOW_MS * 2 ** this.level, LOCKOUT_MAX_MS);
      this.lockedUntil = now + this.lastLockMs;
      this.level++;
      this.failures = [];
    }
  }
}
