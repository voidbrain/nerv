import { sign, verify, type KeyObject } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  canonical,
  keyIdentity,
  mainOf as registryMain,
  publicKeyFrom,
  type BaseEntry,
  type SignedRecord,
} from './kaji.ts';
import {
  readConfig,
  validateChannelFresh,
  validateTimeZone,
  type ScheduleSettings,
  type SettingsOverlay,
} from './config.ts';
import { DEFAULT_UPDATE_SCHEDULE, validateUpdateSchedule } from './update-policy.ts';
import { transaction } from './sqlite-transaction.ts';
/**
 * F-110-T05: settings edited once on the main base reach every base over the Kaji line, signed by the main base's key;
 * a base may override a value for itself. The contract is docs/design/F-110-T05-common-settings.md: only the current main
 * signs, at a coordinator epoch of 1 or more; every record is checked on receipt, every time; (epoch, seq) only rises and
 * is kept in SQLite, so the order outlives a restart; only the allow-listed keys travel, and one unknown key refuses all.
 */
export const COMMON_SETTINGS_SCHEMA = `
 CREATE TABLE IF NOT EXISTS common_settings(id INTEGER PRIMARY KEY CHECK(id=1), epoch INTEGER NOT NULL, seq INTEGER NOT NULL, issuer TEXT NOT NULL, issuer_key TEXT NOT NULL, body TEXT NOT NULL, signature TEXT NOT NULL, received TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS settings_override(key TEXT PRIMARY KEY, value TEXT NOT NULL, set_at TEXT NOT NULL);`;
/**
 * What may be common. The five update-schedule fields travel as one value because they are validated together (an apply
 * hour inside the no-apply window is refused). Never common: tokens and keys, updatePolicy.enabled, syncThreshold and the
 * rest of scrolls.json, tool grants, offers, seats, the EVA level, paths.
 */
export const COMMON_KEYS = ['updatePolicy.schedule', 'brief.at', 'timeZone', 'channelFreshSeconds'] as const;
export type CommonKey = (typeof COMMON_KEYS)[number];
export type CommonValues = SettingsOverlay;
export interface CommonSettingsBody {
  v: 1;
  kind: 'common-settings';
  root: string;
  issuer: string;
  issuerKey: string;
  coordinatorEpoch: number;
  seq: number;
  issued: string;
  values: CommonValues;
}
export interface CommonSettingsRecord {
  body: CommonSettingsBody;
  signature: string;
}
/** A refused record or write: `status` is the HTTP answer, `code` names the rule. */
export class CommonSettingsRefused extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(`${code}: ${message}`);
    this.name = 'CommonSettingsRefused';
    this.status = status;
    this.code = code;
  }
}
/** What a base knows when it checks a record: its pinned root and its own verified registry. */
export interface CommonTrust {
  root: string;
  bases: BaseEntry[];
  records: SignedRecord[];
}
const refuse = (status: number, code: string, message: string): never => {
  throw new CommonSettingsRefused(status, code, message);
};
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
/** The main base and its epoch exactly as Registry.main() and mainEpoch() name them. */
const mainOf = (trust: CommonTrust) => registryMain(trust.records, trust.bases);
function validateValue(key: CommonKey, value: unknown): unknown {
  try {
    if (key === 'updatePolicy.schedule') return validateUpdateSchedule(value);
    if (key === 'timeZone') return validateTimeZone(value);
    if (key === 'channelFreshSeconds') return validateChannelFresh(value);
    if (typeof value !== 'string' || (value !== 'off' && !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)))
      throw new Error('brief.at must be HH:MM or off.');
    return value;
  } catch (e) {
    return refuse(400, 'invalid_value', `${key}: ${e instanceof Error ? e.message : 'invalid'}`);
  }
}
/** One key on the allow-list, or 400 not_allowed. */
function validateCommonKey(key: unknown): CommonKey {
  const name = typeof key === 'string' ? key.slice(0, 60) : 'key';
  if (typeof key !== 'string' || !(COMMON_KEYS as readonly string[]).includes(key))
    return refuse(400, 'not_allowed', `${name} is not a common setting.`);
  return key as CommonKey;
}
/** Every key on the allow-list and every value valid, or the whole set is refused. */
export function validateCommonValues(values: unknown): CommonValues {
  if (!isObject(values)) return refuse(400, 'malformed', 'values must be an object.');
  for (const key of Object.keys(values))
    if (!(COMMON_KEYS as readonly string[]).includes(key))
      refuse(400, 'not_allowed', `${key.slice(0, 60)} is not a common setting.`);
  const out: Record<string, unknown> = {};
  for (const key of COMMON_KEYS) if (key in values) out[key] = validateValue(key, values[key]);
  return out as CommonValues;
}
export function signCommonSettings(key: KeyObject, body: CommonSettingsBody): CommonSettingsRecord {
  return { body, signature: sign(null, Buffer.from(canonical(body)), key).toString('base64') };
}
/** Item 3 of the contract: the checks a record passes on receipt, every time, against this base's own registry. */
export function checkCommonRecord(record: unknown, trust: CommonTrust): CommonSettingsBody {
  if (!isObject(record) || !isObject(record.body) || typeof record.signature !== 'string')
    return refuse(400, 'malformed', 'a common settings record is a signed body.');
  const b = record.body;
  if (
    b.v !== 1 ||
    b.kind !== 'common-settings' ||
    typeof b.root !== 'string' ||
    typeof b.issuer !== 'string' ||
    typeof b.issuerKey !== 'string' ||
    !Number.isSafeInteger(b.coordinatorEpoch) ||
    !Number.isSafeInteger(b.seq) ||
    (b.seq as number) < 1 ||
    typeof b.issued !== 'string' ||
    !Number.isFinite(Date.parse(b.issued)) ||
    !isObject(b.values) ||
    Object.keys(b).length !== 9
  )
    return refuse(400, 'malformed', 'the record body is not a common settings body.');
  let good: boolean;
  try {
    good = verify(null, Buffer.from(canonical(b)), publicKeyFrom(b.issuerKey), Buffer.from(record.signature, 'base64'));
  } catch {
    good = false;
  }
  if (!good) refuse(403, 'bad_signature', `the record does not verify against its issuer key.`);
  const issuer = trust.bases.find((e) => e.baseId === b.issuer && e.status === 'enrolled');
  if (!issuer || keyIdentity(issuer.publicKey) !== keyIdentity(b.issuerKey as string))
    refuse(403, 'issuer_key', `${String(b.issuer).slice(0, 16)} is not enrolled with that key.`);
  const { main, epoch } = mainOf(trust);
  if (b.issuer !== main) refuse(403, 'not_main', `${String(b.issuer).slice(0, 16)} is not the main base.`);
  if (epoch < 1) refuse(403, 'epoch', 'the main base has no coordinator epoch: run kaji adopt first.');
  if (b.coordinatorEpoch !== epoch)
    refuse(403, 'epoch', `the record is for epoch ${String(b.coordinatorEpoch)}, the main base is at ${epoch}.`);
  if (keyIdentity(b.root as string) !== keyIdentity(trust.root))
    refuse(403, 'root', 'the record names another Key of Nebuchadnezzar.');
  validateCommonValues(b.values);
  return b as unknown as CommonSettingsBody;
}
/** One setting as this base runs it: this base's override, else the common value with its issuer and seq. */
export interface SettingInForce {
  value: unknown;
  from: 'base' | 'common';
  issuer?: string;
  seq?: number;
  /** Item 9: set by a base since revoked or unlinked; it stays until the main base sends new values. */
  revokedIssuer?: boolean;
}
interface StoredRow {
  epoch: number;
  seq: number;
  body: string;
  signature: string;
}
/** The stored common record and this base's overrides, in SQLite. */
export class CommonSettings {
  private readonly db: DatabaseSync;
  private readonly log: (line: string) => void;
  private readonly onChange: (overlay: CommonValues) => void;
  private cache?: CommonValues;
  /** `onChange` gets the values in force after every change (the service writes them to settings-in-force.json). */
  constructor(
    db: DatabaseSync,
    log: (line: string) => void = () => {},
    onChange: (overlay: CommonValues) => void = () => {},
  ) {
    this.db = db;
    this.log = log;
    this.onChange = onChange;
    db.exec(COMMON_SETTINGS_SCHEMA);
  }
  private changed(): void {
    this.cache = undefined;
    this.onChange(this.overlay());
  }
  private row(): StoredRow | undefined {
    return this.db.prepare('SELECT epoch,seq,body,signature FROM common_settings WHERE id=1').get() as
      StoredRow | undefined;
  }
  head(): { epoch: number; seq: number } | undefined {
    const r = this.row();
    return r ? { epoch: r.epoch, seq: r.seq } : undefined;
  }
  record(): CommonSettingsRecord | undefined {
    const r = this.row();
    return r ? { body: JSON.parse(r.body) as CommonSettingsBody, signature: r.signature } : undefined;
  }
  /** Items 3–5: checked every time, then kept only when (epoch, seq) is strictly newer than the stored pair. */
  receive(record: unknown, trust: CommonTrust, now = new Date()): 'applied' | 'known' {
    const body = checkCommonRecord(record, trust);
    const signature = (record as CommonSettingsRecord).signature;
    const outcome = transaction(this.db, () => {
      const r = this.row();
      if (r && body.coordinatorEpoch === r.epoch && body.seq === r.seq) {
        if (r.body === canonical(body)) return 'known';
        refuse(409, 'stale_settings', `seq ${body.seq} is already held with other values.`);
      }
      if (r && (body.coordinatorEpoch < r.epoch || (body.coordinatorEpoch === r.epoch && body.seq < r.seq)))
        refuse(409, 'stale_settings', `seq ${body.seq} at epoch ${body.coordinatorEpoch} is older than the one held.`);
      this.db
        .prepare(
          'INSERT INTO common_settings VALUES(1,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET epoch=excluded.epoch,seq=excluded.seq,issuer=excluded.issuer,issuer_key=excluded.issuer_key,body=excluded.body,signature=excluded.signature,received=excluded.received',
        )
        .run(
          body.coordinatorEpoch,
          body.seq,
          body.issuer,
          body.issuerKey,
          canonical(body),
          signature,
          now.toISOString(),
        );
      this.log(
        `Common settings: applied seq ${body.seq} from ${body.issuer} (epoch ${body.coordinatorEpoch}): ${Object.keys(body.values).join(', ') || 'none'}.`,
      );
      return 'applied' as const;
    });
    if (outcome === 'applied') this.changed();
    return outcome;
  }
  /**
   * Item 8, on the main base: the next record is the stored common values plus the owner's edit, never the values in
   * force or config.json, so an override never travels. It is stored here through the same checks as on any base.
   */
  issue(
    edit: unknown,
    signer: { baseId: string; privateKey: KeyObject; publicKey: string },
    trust: CommonTrust,
    now = new Date(),
  ): CommonSettingsRecord {
    const changes = validateCommonValues(edit);
    const { main, epoch } = mainOf(trust);
    if (signer.baseId !== main) refuse(403, 'not_main', 'only the main base changes settings for every base.');
    if (epoch < 1) refuse(403, 'epoch', 'the main base has no coordinator epoch: run kaji adopt first.');
    const held = this.record();
    const record = signCommonSettings(signer.privateKey, {
      v: 1,
      kind: 'common-settings',
      root: trust.root,
      issuer: signer.baseId,
      issuerKey: signer.publicKey,
      coordinatorEpoch: epoch,
      seq: held && held.body.coordinatorEpoch === epoch ? held.body.seq + 1 : 1,
      issued: now.toISOString(),
      values: { ...(held?.body.values ?? {}), ...changes },
    });
    this.receive(record, trust, now);
    return record;
  }
  /** Item 7: written only by this base's own dashboard or API. */
  setOverride(key: CommonKey, value: unknown, now = new Date()): void {
    const valid = validateCommonValues({ [key]: value })[key];
    this.db
      .prepare(
        'INSERT INTO settings_override VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,set_at=excluded.set_at',
      )
      .run(key, JSON.stringify(valid), now.toISOString());
    this.changed();
  }
  /** F-110-T09: deletes one override (allow-listed key only) so the common value or local config applies again. */
  clearOverride(key: unknown): boolean {
    const valid = validateCommonKey(key);
    const changes = Number(this.db.prepare('DELETE FROM settings_override WHERE key=?').run(valid).changes);
    if (changes > 0) this.changed();
    return changes > 0;
  }
  private overrides(): CommonValues {
    const rows = this.db.prepare('SELECT key,value FROM settings_override').all() as { key: string; value: string }[];
    return Object.fromEntries(
      rows.filter((r) => (COMMON_KEYS as readonly string[]).includes(r.key)).map((r) => [r.key, JSON.parse(r.value)]),
    ) as CommonValues;
  }
  /** The values this base runs with, for config: the override, then the common value (the code default is below). */
  overlay(): CommonValues {
    return (this.cache ??= { ...(this.record()?.body.values ?? {}), ...this.overrides() });
  }
  /** Item 11: each setting with where its value comes from, for the dashboard's "common" or "this base" mark. */
  inForce(bases: BaseEntry[]): Partial<Record<CommonKey, SettingInForce>> {
    const held = this.record()?.body;
    const own = this.overrides() as Record<string, unknown>;
    const revoked = !!held && !bases.some((b) => b.baseId === held.issuer && b.status === 'enrolled');
    const out: Partial<Record<CommonKey, SettingInForce>> = {};
    for (const key of COMMON_KEYS) {
      if (key in own) out[key] = { value: own[key], from: 'base' };
      else if (held && key in held.values)
        out[key] = {
          value: (held.values as Record<string, unknown>)[key],
          from: 'common',
          issuer: held.issuer,
          seq: held.seq,
          ...(revoked ? { revokedIssuer: true } : {}),
        };
    }
    return out;
  }
}
/** What the Kaji link asks of this base's common settings; `trust` reads this base's own registry at each call. */
export interface CommonSettingsPort {
  head(): { epoch: number; seq: number } | undefined;
  record(): CommonSettingsRecord | undefined;
  /** `from` is the sending base of a push (it must be main); a pulled record has none, its checks are the same. */
  receive(record: unknown, from?: string): Promise<'applied' | 'known'>;
}
export function commonSettingsPort(store: CommonSettings, trust: () => Promise<CommonTrust>): CommonSettingsPort {
  return {
    head: () => store.head(),
    record: () => store.record(),
    receive: async (record, from) => {
      const t = await trust();
      if (from !== undefined && from !== mainOf(t).main)
        refuse(403, 'not_main', `${from} is not the main base; only the main base sends common settings.`);
      return store.receive(record, t);
    },
  };
}
/** What the dashboard reads: whether this base is main (it alone edits common values) and each setting's source. */
export interface CommonSettingsView {
  main: boolean;
  mainBase: string | null;
  head: { epoch: number; seq: number } | null;
  settings: Partial<Record<CommonKey, SettingInForce>>;
}
/** F-110-T09: the outcome of deleting one base override, with the value then in force. */
export interface ClearedOverride {
  key: CommonKey;
  cleared: boolean;
  value: unknown;
  from: 'common' | 'default';
  issuer?: string;
  seq?: number;
  revokedIssuer?: boolean;
}
/** The running service's side: the dashboard view, the main base's common change, this base's override writes. */
export interface CommonSettingsService {
  view(): Promise<CommonSettingsView>;
  /** Main only: signs the next record with the owner's edit and pushes it to every base; answers its seq and takers. */
  change(values: unknown): Promise<{ seq: number; took: number }>;
  /** Writes an override for each value that differs from the one in force (an unchanged form pins nothing). */
  overrideChanged(values: CommonValues, inForce: CommonValues): void;
  /** F-110-T09: deletes one override (allow-listed key only) and answers with the value then in force. */
  clearOverride(key: unknown, fallback: (key: CommonKey) => unknown): Promise<ClearedOverride>;
}
export function commonSettingsService(options: {
  store: CommonSettings;
  trust: () => Promise<CommonTrust>;
  signer: { baseId: string; privateKey: KeyObject; publicKey: string };
  push: (record: CommonSettingsRecord) => Promise<number>;
}): CommonSettingsService {
  const { store, trust, signer, push } = options;
  return {
    view: async () => {
      const t = await trust();
      const { main } = mainOf(t);
      return {
        main: main === signer.baseId,
        mainBase: main ?? null,
        head: store.head() ?? null,
        settings: store.inForce(t.bases),
      };
    },
    change: async (values) => {
      const record = store.issue(values, signer, await trust());
      return { seq: record.body.seq, took: await push(record) };
    },
    overrideChanged: (values, inForce) => {
      for (const key of COMMON_KEYS)
        if (values[key] !== undefined && canonical(values[key]) !== canonical(inForce[key]))
          store.setOverride(key, values[key]);
    },
    clearOverride: async (key, fallback) => {
      const valid = validateCommonKey(key);
      const cleared = store.clearOverride(valid);
      const setting = store.inForce((await trust()).bases)[valid];
      if (setting && setting.from === 'common') {
        return {
          key: valid,
          cleared,
          value: setting.value,
          from: 'common',
          ...(setting.issuer !== undefined ? { issuer: setting.issuer } : {}),
          ...(setting.seq !== undefined ? { seq: setting.seq } : {}),
          ...(setting.revokedIssuer ? { revokedIssuer: true } : {}),
        };
      }
      return { key: valid, cleared, value: fallback(valid), from: 'default' };
    },
  };
}
/** F-110-T09: deletes one override on a linked base and resolves the value then in force (common, else config/default). */
export async function clearBaseOverride(
  service: CommonSettingsService | undefined,
  key: unknown,
  home: string | undefined,
  schedule: () => ScheduleSettings,
): Promise<ClearedOverride> {
  const valid = validateCommonKey(key);
  if (!service) throw new CommonSettingsRefused(404, 'not_linked', 'this base is not on the Kaji line.');
  return service.clearOverride(valid, (k) => {
    if (k === 'updatePolicy.schedule')
      return (home ? readConfig(home).updatePolicy?.schedule : undefined) ?? DEFAULT_UPDATE_SCHEDULE;
    const s = schedule();
    return k === 'brief.at' ? s.brief : s[k];
  });
}
