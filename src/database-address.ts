/** F-174-T79: what NERV keeps of a database connection, and how a pasted address is split. The page reads this too. */
import { isPath } from './database-view.ts';

/** Everything that is saved of a connection. Its password is in the Keychain, under the label, and nowhere here. */
export interface SavedConnection {
  label: string;
  kind: 'sqlite' | 'postgresql' | 'mysql';
  host?: string;
  port?: number;
  database?: string;
  user?: string;
  path?: string;
  /** The name in `~/.ssh/config` of the machine the database is reached through (F-174-T81). */
  hostAlias?: string;
}
export const LABEL_MAX = 60;
/**
 * The label is written between quotes in a line for the security program, so it has no quote, backslash or line break.
 * Half a surrogate pair is no sign: SQLite and the Keychain would keep any two of them as the same one.
 */
export const isLabel = (label: string): boolean =>
  label.length > 0 && label.length <= LABEL_MAX && !/^-|["'\\\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(label);

const PORTS = { postgresql: 5432, mysql: 3306 };
const PLAIN = /^[^\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}/]{1,128}$/u;
/** In a user or a database's name these are mostly the rest of a password or of the address's options. */
const OPTION = /[:;?&=#]/;
/** `user:password@host` whose `postgres:` was lost on the way, or a password given as an option. */
const NO_FILE = /^\/{1,2}[^/:@]*:.*@|[?;&]password=/i;

/**
 * Undefined for what is no address, or one where a sign in the password (`@`, `/`, `#`, `?`, `%`) may have moved a piece
 * of it into another part. The reason never repeats the text, since it may hold a password.
 */
export function splitAddress(text: string): { saved: Omit<SavedConnection, 'label'>; password?: string } | undefined {
  const given = text.trim();
  if (isPath(given)) return NO_FILE.test(given) ? undefined : { saved: { kind: 'sqlite', path: given } };
  const kind = /^postgres(?:ql)?:\/\//i.test(given) ? 'postgresql' : /^mysql:\/\//i.test(given) ? 'mysql' : undefined;
  if (!kind) return undefined;
  try {
    const url = new URL(given);
    const [user, database] = [decodeURIComponent(url.username), decodeURIComponent(url.pathname.slice(1))];
    const password = decodeURIComponent(url.password) || url.searchParams.get('password');
    if (url.hash || /@/.test(url.pathname + url.search)) return undefined;
    // No host starts with "-": a program could take it for an option.
    if (!/^(?:\w[\w.-]*|\[[\da-f:.]+\])$/i.test(url.hostname) || !PLAIN.test(user) || !PLAIN.test(database))
      return undefined;
    if (OPTION.test(user + database) || database.includes('@')) return undefined;
    const port = url.port ? Number(url.port) : PORTS[kind];
    return { saved: { kind, host: url.hostname, port, database, user }, ...(password && { password }) };
  } catch {
    return undefined;
  }
}
