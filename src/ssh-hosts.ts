/**
 * F-174-T24 (docs/decisions/coding-remote-hosts.md, section 2): the SSH hosts the owner saved, a label and the `Host`
 * name of `~/.ssh/config` each, in this base's SQLite and nowhere else: no address, key, passphrase or password, and the
 * table is not one a new main copies (`REPLICATED_COORDINATOR_TABLES`). Plain TypeScript, no framework.
 */
import type { DatabaseSync } from 'node:sqlite';
import { sshAlias } from './ssh-config.ts';
import { SSH_HOSTS_MAX, SSH_LABEL_MAX, type SshHost } from './ssh-hosts-limits.ts';

const REFUSALS = {
  invalid: 'A saved host takes an alias and a label.',
  ftp: 'FTP and FTPS are not offered: SFTP over SSH does the same.',
  unknown: 'That host is not in the SSH config.',
  label: `A label has 1 to ${SSH_LABEL_MAX} characters on one line.`,
  'label-used': 'Another saved host has that label.',
  saved: 'That host is saved already.',
  full: `At most ${SSH_HOSTS_MAX} hosts are saved: remove one first.`,
} as const;

/** A save refused; the message never repeats what was sent. */
export class SshHostRefused extends Error {
  readonly code: keyof typeof REFUSALS;
  constructor(code: keyof typeof REFUSALS) {
    super(REFUSALS[code]);
    this.code = code;
  }
}

export class SshHostStore {
  private readonly db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec('CREATE TABLE IF NOT EXISTS ssh_hosts(alias TEXT PRIMARY KEY, label TEXT NOT NULL)');
  }

  list(): SshHost[] {
    return this.db
      .prepare('SELECT alias, label FROM ssh_hosts ORDER BY rowid')
      .all()
      .map((r) => ({ ...r }) as unknown as SshHost);
  }

  /** Saves one of the hosts the config offers now (`offered`, their names). */
  save(input: unknown, offered: readonly string[]): SshHost[] {
    const v = input as Record<string, unknown> | null;
    if (!v || typeof v !== 'object' || Object.keys(v).sort().join() !== 'alias,label' || typeof v.alias !== 'string')
      throw new SshHostRefused('invalid');
    const alias = v.alias;
    if (/^ftps?:/i.test(alias)) throw new SshHostRefused('ftp');
    if (!sshAlias(alias) || !offered.includes(alias)) throw new SshHostRefused('unknown');
    const label = typeof v.label === 'string' ? v.label.trim() : '';
    // No control or invisible direction character: the label names the machine on the page and in the ledger.
    if (!label || label.length > SSH_LABEL_MAX || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(label))
      throw new SshHostRefused('label');
    const saved = this.list();
    if (saved.some((h) => h.alias === alias)) throw new SshHostRefused('saved');
    if (saved.some((h) => h.label.toLowerCase() === label.toLowerCase())) throw new SshHostRefused('label-used');
    if (saved.length >= SSH_HOSTS_MAX) throw new SshHostRefused('full');
    this.db.prepare('INSERT INTO ssh_hosts(alias, label) VALUES(?, ?)').run(alias, label);
    return this.list();
  }

  remove(alias: string): boolean {
    return this.db.prepare('DELETE FROM ssh_hosts WHERE alias = ?').run(alias).changes > 0;
  }
}
