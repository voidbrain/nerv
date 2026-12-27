import { DatabaseSync } from 'node:sqlite';
import { randomBytes, randomUUID, createHash, X509Certificate } from 'node:crypto';
import { mkdirSync, existsSync, writeFileSync, readFileSync, chmodSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { request } from 'node:https';
import type { PanelLink } from './app-row.ts';
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
export interface Invitation {
  version: 1;
  ticket: string;
  runtimeId: string;
  port: number;
  webPort: number;
  fingerprint: string;
  expiresAt: number;
}
/**
 * What a panel may do, chosen by the owner when the invitation is made. F-011-T09: `queues` pauses and stops a queue;
 * `resume` starts one again, which is work with no card, so it is given apart.
 */
export const PANEL_SCOPES = ['read', 'decide', 'ask', 'queues', 'resume'] as const;
export type PanelScope = (typeof PANEL_SCOPES)[number];
export interface PanelClient {
  id: string;
  label: string;
  scopes: PanelScope[];
  /** When its key ends. */
  expires: number;
}
/**
 * The host name of a panel that has a web page of its own, as it says so when it pairs: only `http://<name>.local/nerv`
 * with that same name, so what NERV later links to is an address on the home network and nothing else.
 */
export function panelHost(name: unknown, page: unknown): string | null {
  return typeof name === 'string' &&
    /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38}[A-Za-z0-9])?$/.test(name) &&
    page === panelPage(name)
    ? name
    : null;
}
const panelPage = (host: string) => `http://${host}.local/nerv`;
/** `read` always, once each and in a fixed order; anything unknown is refused. */
function panelScopes(value: unknown): PanelScope[] {
  if (!Array.isArray(value) || value.some((v) => !PANEL_SCOPES.includes(v as PanelScope)))
    throw new Error('Panel scopes are read, decide, ask, queues and resume.');
  return PANEL_SCOPES.filter((s) => s === 'read' || value.includes(s));
}
export class NativeAuth {
  private db: DatabaseSync;
  readonly runtimeId: string;
  readonly home: string;
  constructor(home: string) {
    this.home = resolve(home);
    mkdirSync(home, { recursive: true, mode: 0o700 });
    const path = join(home, 'native-auth.sqlite');
    this.db = new DatabaseSync(path);
    chmodSync(path, 0o600);
    const version = this.db.prepare('PRAGMA user_version').get() as { user_version: number };
    if (version.user_version > 1) {
      this.db.close();
      throw new Error('Native credential schema is newer than this Nodo version.');
    }
    this.db.exec(
      `PRAGMA busy_timeout=2000;PRAGMA user_version=1;CREATE TABLE IF NOT EXISTS identity(id TEXT NOT NULL);CREATE TABLE IF NOT EXISTS tickets(hash TEXT PRIMARY KEY,label TEXT NOT NULL,expires INTEGER NOT NULL);CREATE TABLE IF NOT EXISTS clients(id TEXT PRIMARY KEY,hash TEXT UNIQUE NOT NULL,label TEXT NOT NULL,expires INTEGER NOT NULL,revoked INTEGER NOT NULL DEFAULT 0);`,
    );
    // F-011-T08: panels have their own tables, so a panel's key is never a companion's, here or in an earlier version. The
    // schema version stays 1: an earlier version refuses a higher one and could not start after an update is rolled back.
    this.db.exec(
      'CREATE TABLE IF NOT EXISTS panel_tickets(hash TEXT PRIMARY KEY,label TEXT NOT NULL,scopes TEXT NOT NULL,expires INTEGER NOT NULL);CREATE TABLE IF NOT EXISTS panels(id TEXT PRIMARY KEY,hash TEXT UNIQUE NOT NULL,label TEXT NOT NULL,scopes TEXT NOT NULL,expires INTEGER NOT NULL,revoked INTEGER NOT NULL DEFAULT 0,host TEXT);',
    );
    this.db.prepare('INSERT INTO identity SELECT ? WHERE NOT EXISTS(SELECT 1 FROM identity)').run(randomUUID());
    this.runtimeId = (this.db.prepare('SELECT id FROM identity').get() as { id: string }).id;
  }
  issue(label: string, now = Date.now()) {
    if (typeof label !== 'string' || !label.trim() || label.length > 60)
      throw new Error('Client label must contain 1–60 characters.');
    this.db.prepare('DELETE FROM tickets WHERE expires<=?').run(now);
    if ((this.db.prepare('SELECT count(*) AS n FROM tickets').get() as { n: number }).n >= 8)
      throw new Error('Too many pending invitations.');
    const ticket = randomBytes(32).toString('hex'),
      expiresAt = now + 120000;
    this.db.prepare('INSERT INTO tickets VALUES(?,?,?)').run(hash(ticket), label.trim(), expiresAt);
    return { ticket, expiresAt };
  }
  claim(ticket: string, now = Date.now()) {
    return this.exchange(ticket, now);
  }
  renew(ticket: string, token: string, now = Date.now()) {
    if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) throw new Error('Invalid renewal credential.');
    return this.exchange(ticket, now, token);
  }
  private exchange(ticket: string, now: number, renewToken?: string) {
    if (typeof ticket !== 'string' || !/^[a-f0-9]{64}$/.test(ticket)) throw new Error('Invalid or expired invitation.');
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const row = this.db.prepare('SELECT label,expires FROM tickets WHERE hash=?').get(hash(ticket)) as
        { label: string; expires: number } | undefined;
      if (!row || row.expires <= now) throw new Error('Invalid or expired invitation.');
      if (renewToken) {
        const current = this.db
          .prepare('SELECT id FROM clients WHERE hash=? AND expires>? AND revoked=0')
          .get(hash(renewToken), now) as { id: string } | undefined;
        if (!current) throw new Error('Invalid renewal credential.');
        this.db.prepare('UPDATE clients SET revoked=1 WHERE id=?').run(current.id);
      }
      this.db.prepare('DELETE FROM clients WHERE expires<=? OR revoked=1').run(now);
      if ((this.db.prepare('SELECT count(*) AS n FROM clients').get() as { n: number }).n >= 32)
        throw new Error('Too many paired clients.');
      const clientId = randomUUID(),
        token = randomBytes(32).toString('hex'),
        expiresAt = now + 30 * 86400000;
      this.db.prepare('DELETE FROM tickets WHERE hash=?').run(hash(ticket));
      this.db
        .prepare('INSERT INTO clients(id,hash,label,expires) VALUES(?,?,?,?)')
        .run(clientId, hash(token), row.label, expiresAt);
      this.db.exec('COMMIT');
      return { clientId, token, expiresAt, runtimeId: this.runtimeId, scopes: ['read'] };
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }
  authenticate(token: string, now = Date.now()) {
    if (!/^[a-f0-9]{64}$/.test(token)) return false;
    return !!this.db.prepare('SELECT id FROM clients WHERE hash=? AND expires>? AND revoked=0').get(hash(token), now);
  }
  /** F-011-T08: an invitation for a panel; its scopes are fixed here and the panel cannot ask for others. */
  issuePanel(label: unknown, scopes: unknown, now = Date.now()) {
    if (typeof label !== 'string' || !label.trim() || label.length > 60)
      throw new Error('Client label must contain 1–60 characters.');
    const granted = panelScopes(scopes);
    this.db.prepare('DELETE FROM panel_tickets WHERE expires<=?').run(now);
    if ((this.db.prepare('SELECT count(*) AS n FROM panel_tickets').get() as { n: number }).n >= 8)
      throw new Error('Too many pending invitations.');
    const ticket = randomBytes(32).toString('hex'),
      expiresAt = now + 120000;
    this.db
      .prepare('INSERT INTO panel_tickets VALUES(?,?,?,?)')
      .run(hash(ticket), label.trim(), granted.join(' '), expiresAt);
    return { ticket, expiresAt, scopes: granted };
  }
  /** The owner's new invitation for a name replaces the panel that had it: its earlier key ends here. */
  claimPanel(ticket: unknown, now = Date.now(), host: string | null = null) {
    if (typeof ticket !== 'string' || !/^[a-f0-9]{64}$/.test(ticket)) throw new Error('Invalid or expired invitation.');
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const row = this.db
        .prepare('SELECT label,scopes FROM panel_tickets WHERE hash=? AND expires>?')
        .get(hash(ticket), now) as { label: string; scopes: string } | undefined;
      if (!row) throw new Error('Invalid or expired invitation.');
      this.db.prepare('DELETE FROM panel_tickets WHERE hash=?').run(hash(ticket));
      this.db.prepare('DELETE FROM panels WHERE expires<=? OR revoked=1 OR label=?').run(now, row.label);
      if ((this.db.prepare('SELECT count(*) AS n FROM panels').get() as { n: number }).n >= 8)
        throw new Error('Too many paired panels.');
      const clientId = randomUUID(),
        token = randomBytes(32).toString('hex'),
        expiresAt = now + 30 * 86400000;
      this.db
        .prepare('INSERT INTO panels(id,hash,label,scopes,expires,host) VALUES(?,?,?,?,?,?)')
        .run(clientId, hash(token), row.label, row.scopes, expiresAt, host);
      this.db.exec('COMMIT');
      return { clientId, token, expiresAt, runtimeId: this.runtimeId, scopes: row.scopes.split(' ') as PanelScope[] };
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }
  panel(token: string, now = Date.now()): PanelClient | undefined {
    if (!/^[a-f0-9]{64}$/.test(token)) return undefined;
    const row = this.db
      .prepare('SELECT id,label,scopes,expires FROM panels WHERE hash=? AND expires>? AND revoked=0')
      .get(hash(token), now) as { id: string; label: string; scopes: string; expires: number } | undefined;
    return row && { ...row, scopes: row.scopes.split(' ') as PanelScope[] };
  }
  /** The paired panels that have a web page, for the Apps page; a withdrawn or ended one is not among them. */
  panelPages(now = Date.now()): PanelLink[] {
    const rows = this.db
      .prepare('SELECT id,label,host FROM panels WHERE host IS NOT NULL AND expires>? AND revoked=0 ORDER BY label')
      .all(now) as { id: string; label: string; host: string }[];
    return rows.map((r) => ({ id: r.id, name: r.label, host: r.host, address: panelPage(r.host) }));
  }
  clients() {
    const panels = this.db.prepare('SELECT id,label,expires,revoked,scopes FROM panels ORDER BY expires').all();
    return [
      ...this.db.prepare('SELECT id,label,expires,revoked FROM clients ORDER BY expires').all(),
      ...panels.map((p) => ({ ...p, kind: 'panel', scopes: String(p.scopes).split(' ') })),
    ];
  }
  revoke(id: string) {
    return ['clients', 'panels'].some(
      (table) => Number(this.db.prepare(`UPDATE ${table} SET revoked=1 WHERE id=?`).run(id).changes) > 0,
    );
  }
  close() {
    this.db.close();
  }
}
/**
 * B-072: `openssl` and the key-generation bound are injectable for tests; a timeout, a missing openssl and a failed
 * openssl are reported apart, and a failed run removes the files it created so a retry is not blocked.
 */
export function initializeNativeTLS(home: string, options: { openssl?: string; timeoutMs?: number } = {}) {
  const timeoutMs = options.timeoutMs ?? 60000;
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const key = join(home, 'native-key.pem'),
    cert = join(home, 'native-cert.pem');
  if (existsSync(key) !== existsSync(cert))
    throw new Error('Incomplete native TLS files; restore them before retrying.');
  if (!existsSync(cert)) {
    const config = join(home, 'native-tls.cnf');
    writeFileSync(
      config,
      '[req]\nprompt=no\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\nCN=localhost\n[ext]\nsubjectAltName=DNS:localhost,IP:127.0.0.1\nbasicConstraints=critical,CA:TRUE\nkeyUsage=critical,digitalSignature,keyEncipherment,keyCertSign\nextendedKeyUsage=serverAuth\n',
      { mode: 0o600 },
    );
    const result = spawnSync(
      options.openssl ?? 'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-sha256',
        '-days',
        '365',
        '-config',
        config,
        '-keyout',
        key,
        '-out',
        cert,
      ],
      { stdio: 'ignore', timeout: timeoutMs },
    );
    if (result.error || result.status !== 0) {
      rmSync(key, { force: true });
      rmSync(cert, { force: true });
      const code = (result.error as NodeJS.ErrnoException | undefined)?.code;
      if (code === 'ENOENT')
        throw new Error('Native TLS setup failed: openssl was not found. Install openssl and retry.');
      if (code === 'ETIMEDOUT' || result.signal)
        throw new Error(`Native TLS setup failed: openssl timed out after ${timeoutMs / 1000} s. Retry.`);
      throw new Error(
        `Native TLS setup failed: openssl exited with status ${result.status}. Inspect the native TLS config.`,
      );
    }
  }
  chmodSync(key, 0o600);
  chmodSync(cert, 0o600);
  return loadNativeTLS(home)!;
}
export function loadNativeTLS(home: string) {
  const key = join(home, 'native-key.pem'),
    cert = join(home, 'native-cert.pem');
  if (!existsSync(key) && !existsSync(cert)) return undefined;
  if (!existsSync(key) || !existsSync(cert)) throw new Error('Incomplete native TLS files.');
  const certificate = readFileSync(cert),
    parsed = new X509Certificate(certificate);
  if (Date.parse(parsed.validTo) <= Date.now())
    throw new Error('Native certificate expired; rotate it and pair clients again.');
  return {
    key: readFileSync(key),
    cert: certificate,
    fingerprint: parsed.fingerprint256.replaceAll(':', '').toLowerCase(),
  };
}
/** CLI administration trusts the persisted certificate, never a network-supplied pin. */
export function nativeAdmin(
  home: string,
  port: number,
  token: string,
  path: string,
  method = 'GET',
  body?: object,
): Promise<unknown> {
  const tls = loadNativeTLS(home);
  if (!tls) throw new Error('Run native-init and restart NERV Agency first.');
  return new Promise((resolve, reject) => {
    const req = request(
      {
        hostname: '127.0.0.1',
        port,
        path,
        method,
        ca: tls.cert,
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        timeout: 5000,
      },
      (res) => {
        let data = '';
        res.on('data', (chunk) => {
          data += chunk;
          if (data.length > 65536) res.destroy(new Error('Response too large.'));
        });
        res.on('error', reject);
        res.on('end', () => {
          try {
            const value: unknown = JSON.parse(data);
            if ((res.statusCode ?? 500) >= 400)
              reject(new Error('Native administration failed; inspect service status.'));
            else resolve(value);
          } catch {
            reject(new Error('Invalid native response.'));
          }
        });
      },
    );
    req.on('timeout', () => req.destroy(new Error('Native administration timed out.')));
    req.on('error', reject);
    req.end(body ? JSON.stringify(body) : undefined);
  });
}
