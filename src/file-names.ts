/** What the names on a path say: what is hidden, and what keeps keys or sign-ins (src/files.ts decides with it). */
import { basename, relative, sep } from 'node:path';

/** The disks here do not tell capitals apart, so no comparison does. */
export const inside = (path: string, folder: string): boolean =>
  (path + sep).toLowerCase().startsWith((folder + sep).toLowerCase());
export const names = (path: string, folder: string): string[] =>
  relative(folder.toLowerCase(), path.toLowerCase()).split(sep).filter(Boolean);
export const closed = (parts: string[]): boolean => parts.some((n) => n.startsWith('.') || n === 'library');

const CODE = /\.(?:[cm]?[jt]sx?|py|rb|go|rs|java|kts?|swift|c|cc|cpp|h|hpp|cs|php|scala|dart|vue|svelte|html|s?css)$/;
/** Files and folders that git and tools keep sign-ins and keys in, a copy or a variant of one too (.npmrc-ci). */
const SIGN_INS = [
  /^\.(?:npmrc|netrc|git-credentials|pypirc|pgpass|htpasswd|vault-token|dockercfg|my\.cnf)(?:[^a-z0-9].*)?$/,
  /^\.(?:aws|ssh|gnupg|kube)(?:[.~ ].*)?$/,
  /^\.env|\.tfstate|\.git$/,
];
/** `parts` as `names` gives them, in small letters. */
export const keepsSignIns = (parts: string[]): boolean =>
  parts.some(
    (n, i) =>
      SIGN_INS.some((name) => name.test(n)) ||
      (/\.env(?:[^a-z0-9].*)?$/.test(n) && !CODE.test(n)) ||
      (n.startsWith('config.json') && parts[i - 1] === '.docker'),
  );
/** What a copy of a file has after its name. */
const COPY = /(?:~|[. ](?:bak|backup|old|orig|save|copy|\d+))+$/;
/** A key, a store of passwords or a list of them by its name. Code may be called so: that opens. */
export function holdsKeys(path: string): boolean {
  const name = basename(path).toLowerCase().replace(COPY, '');
  if (CODE.test(name)) return false;
  return (
    (/^id_(?:(?:rsa|dsa|ecdsa|ed25519).*|[^.]*)$/.test(name) && !name.endsWith('.pub')) ||
    /\.(?:pem|key|p12|pfx|ppk|kdbx|jwk)$|^credentials/.test(name) ||
    /(?:password|bitwarden|lastpass|accesskeys|^logins).*\.(?:csv|json)$/.test(name)
  );
}

/** The text of a file; undefined when it is none. */
export function readable(bytes: Buffer): string | undefined {
  if (bytes.includes(0)) return undefined;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

/** Whether the name of a file of a project (`path` from its folder) keeps it closed here: a comparison refuses it too. */
export const closedByName = (path: string): boolean =>
  keepsSignIns(path.toLowerCase().split('/').filter(Boolean)) || holdsKeys(path);
