/**
 * F-174-T79 (docs/decisions/coding-database-panel.md, section 2): the saved connections of the Database window, in this
 * base's SQLite, and their passwords in the Keychain (src/database-keychain.ts). The table is not one a new main copies
 * (`REPLICATED_COORDINATOR_TABLES`): the Keychain entries stay on this Mac.
 */
import { createHash } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { DatabaseSync } from 'node:sqlite';
import { isLabel, LABEL_MAX, splitAddress, type SavedConnection } from './database-address.ts';
import { PASSWORD_MAX_BYTES, type Keychain } from './database-keychain.ts';
import { sshAlias } from './ssh-config.ts';

const REFUSALS = {
  label: `A name has 1 to ${LABEL_MAX} characters, without quotes or backslashes.`,
  'label-used': 'Another saved connection has that name.',
  address: 'This is no address NERV can split safely. Leave the password out of it and give it on its own.',
  password: `A password has at most ${PASSWORD_MAX_BYTES} bytes, and a file has none.`,
  host: 'That is no name of an SSH host.',
  'no-keychain': 'This base has no macOS Keychain, and NERV keeps a password nowhere else: save it without one.',
  elsewhere:
    'The macOS Keychain has a password of this name for another server, perhaps from another NERV: choose another name. When no NERV uses it, remove nerv-db with this name in Keychain Access.',
  keychain: 'The macOS Keychain did not do this, so nothing was changed.',
  unread: 'NERV could not read what was sent.',
  gone: 'No saved connection has that name.',
  off: 'Databases open only from the dashboard or a paired phone, while terminals are on.',
} as const;

/** The message never repeats what was sent: it may hold a password. */
export class ConnectionRefused extends Error {
  readonly code: keyof typeof REFUSALS;
  constructor(code: keyof typeof REFUSALS) {
    super(REFUSALS[code]);
    this.code = code;
  }
}

/**
 * The server and the user a password was typed for. It is kept with the password, so that a name which comes to mean
 * another server never sends the old password there.
 */
const targetOf = (c: SavedConnection): string =>
  createHash('sha256')
    .update(JSON.stringify([c.kind, c.host, c.port, c.database, c.user, c.hostAlias ?? null]))
    .digest('hex');

export class DatabaseConnections {
  private readonly db: DatabaseSync;
  private readonly keychain: Keychain;
  /** One change at a time: the row and the Keychain entry of a name go together. */
  private last: Promise<unknown> = Promise.resolve();
  constructor(db: DatabaseSync, keychain: Keychain) {
    this.db = db;
    this.keychain = keychain;
    db.exec(
      'CREATE TABLE IF NOT EXISTS database_connections(label TEXT PRIMARY KEY, kind TEXT NOT NULL, host TEXT, ' +
        'port INTEGER, database TEXT, user TEXT, path TEXT, host_alias TEXT)',
    );
  }

  get hasKeychain(): boolean {
    return this.keychain.here();
  }

  /** For the moment a server's connection opens (F-174-T80), held in memory only. Undefined when none was typed for it. */
  async password(label: string): Promise<string | undefined> {
    const saved = this.list().find((c) => c.label === label);
    if (!saved || saved.kind === 'sqlite' || !this.hasKeychain) return undefined;
    const kept = await this.keychain.read(label);
    const target = targetOf(saved) + ' ';
    return kept?.startsWith(target) ? kept.slice(target.length) : undefined;
  }

  list(): SavedConnection[] {
    return this.db
      .prepare(
        'SELECT label, kind, host, port, database, user, path, host_alias AS hostAlias FROM database_connections ORDER BY rowid',
      )
      .all()
      .map((r) => Object.fromEntries(Object.entries(r).filter(([, v]) => v !== null)) as unknown as SavedConnection);
  }

  /** `address` may hold the password; one given as `password` goes before it. */
  save(input: Record<string, unknown>): Promise<SavedConnection[]> {
    return this.inTurn(async () => {
      const label = typeof input.label === 'string' ? input.label.trim().normalize('NFC') : '';
      if (!isLabel(label)) throw new ConnectionRefused('label');
      if (this.list().some((c) => c.label.toLowerCase() === label.toLowerCase()))
        throw new ConnectionRefused('label-used');
      const split = typeof input.address === 'string' ? splitAddress(input.address) : undefined;
      if (!split) throw new ConnectionRefused('address');
      const { hostAlias = null } = input;
      const { kind, host = null, port = null, database = null, user = null, path = null } = split.saved;
      if (hostAlias !== null && (typeof hostAlias !== 'string' || kind === 'sqlite' || !sshAlias(hostAlias)))
        throw new ConnectionRefused('host');
      const { password: given = '' } = input;
      if (typeof given !== 'string' || (given && kind === 'sqlite')) throw new ConnectionRefused('password');
      const password = given || split.password;
      let undo = async (): Promise<void> => {};
      if (password) {
        if (Buffer.byteLength(password) > PASSWORD_MAX_BYTES) throw new ConnectionRefused('password');
        if (!this.hasKeychain) throw new ConnectionRefused('no-keychain');
        const target = targetOf({ label, ...split.saved, ...(hostAlias !== null && { hostAlias }) }) + ' ';
        // Every NERV of this Mac keeps its passwords in the one Keychain.
        const before = await this.keychain.read(label).catch(() => {
          throw new ConnectionRefused('keychain');
        });
        if (before !== undefined && !before.startsWith(target)) throw new ConnectionRefused('elsewhere');
        undo = () => (before === undefined ? this.keychain.remove(label) : this.keychain.save(label, before));
        try {
          await this.keychain.save(label, target + password);
        } catch {
          await undo().catch(() => {});
          throw new ConnectionRefused('keychain');
        }
      }
      try {
        this.db
          .prepare(
            'INSERT INTO database_connections(label, kind, host, port, database, user, path, host_alias) ' +
              'VALUES(?, ?, ?, ?, ?, ?, ?, ?)',
          )
          .run(label, kind, host, port, database, user, path, hostAlias);
      } catch (e) {
        await undo().catch(() => {});
        throw e;
      }
      return this.list();
    });
  }

  remove({ label }: Record<string, unknown>): Promise<SavedConnection[]> {
    return this.inTurn(async () => {
      const saved = this.list().find((c) => c.label === label);
      if (!saved) throw new ConnectionRefused('gone');
      // A file never had a password, and a base without a Keychain has none to remove.
      if (saved.kind !== 'sqlite' && this.hasKeychain) {
        try {
          // Not the entry another NERV of this Mac has under this name.
          const kept = await this.keychain.read(saved.label);
          if (kept?.startsWith(targetOf(saved) + ' ')) await this.keychain.remove(saved.label);
        } catch {
          throw new ConnectionRefused('keychain');
        }
      }
      this.db.prepare('DELETE FROM database_connections WHERE label = ?').run(saved.label);
      return this.list();
    });
  }

  private inTurn<T>(work: () => Promise<T>): Promise<T> {
    const done = this.last.then(work);
    this.last = done.catch(() => {});
    return done;
  }
}

/** `/api/databases/connections`: GET the saved ones, POST one with its address, DELETE one by its label. */
export async function handleConnectionRoute(
  connections: DatabaseConnections,
  req: IncomingMessage,
  may: () => boolean,
  readBody: (req: IncomingMessage) => Promise<Record<string, unknown>>,
  reply: (status: number, value: unknown) => void,
): Promise<void> {
  try {
    if (!may()) throw new ConnectionRefused('off');
    const keychain = connections.hasKeychain;
    if (req.method === 'GET') return reply(200, { connections: connections.list(), keychain });
    if (req.method !== 'POST' && req.method !== 'DELETE') return reply(404, { error: 'Unknown operation.' });
    // The reason names a piece of the text it could not read, which may be a password.
    const input = await readBody(req).catch(() => {
      throw new ConnectionRefused('unread');
    });
    if (!may()) throw new ConnectionRefused('off');
    const saved = await (req.method === 'POST' ? connections.save(input) : connections.remove(input));
    reply(200, { connections: saved, keychain });
  } catch (e) {
    if (!(e instanceof ConnectionRefused)) throw e;
    reply(e.code === 'off' ? 403 : 400, { error: e.message, code: e.code });
  }
}
