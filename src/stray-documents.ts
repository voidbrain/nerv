/**
 * F-256-T82: the documents, drawings and pictures about NERV or a project that stand outside NERV and every repository.
 * Beside the repositories everything counts; in the owner's own folders and among the agents' plans only what names NERV
 * or a project. It moves nothing itself: a finding keeps the path and where it belongs, never what the file says.
 * A symlink is a link and no document. `~/.nerv/stray-documents.json` says why a path stays where it is: {"~/x.md": "why"}.
 * Plain TypeScript.
 */
import { readdir, readFile } from 'node:fs/promises';
import { basename, dirname, join, sep } from 'node:path';
import { redactOutput } from './coding-job-output.ts';
import type { Found, Reading } from './keeper.ts';
import { whyFailed } from './why-failed.ts';

const TEXT = /\.(?:md|markdown|txt|html?|svg|mmd|drawio|excalidraw)$/i;
const PICTURE = /\.(?:png|jpe?g|gif|webp|pdf)$/i;
/** Folders of the owner and of the agents, from his home. An agent's own memory is not read: it only links to NERV. */
const PLACES = ['Downloads', 'Desktop', 'Documents', '.claude/plans'];
const LEFT_OUT = '~/.nerv/stray-documents.json';
const PRIVATE = '~/.nerv/private-notes';
const PRIVATE_NAME = /(?<![a-z])(?:private|privat[oaie]|personal|personale|secret|segret[oi])(?![a-z])/i;
const EMAIL = /[\w.+-]+@[\w-]+\.[a-z]{2,}/i;
const DEPTH = 4;
/** More than this in one place is no folder of documents; it is said and not read to its end. */
const ENTRIES = 20_000;

interface Repo {
  id: string;
  localPath: string;
}

/**
 * The documents of a folder; what is a repository or a worktree, hidden or installed is not entered. `unread` hears each
 * folder that could not be read, or that holds too much.
 */
async function documentsIn(root: string, depth: number, unread: (path: string) => void): Promise<string[]> {
  const out: string[] = [];
  let seen = 0;
  const walk = async (folder: string, left: number): Promise<void> => {
    if (seen > ENTRIES) return;
    const entries = await readdir(folder, { withFileTypes: true }).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== 'ENOENT') unread(folder);
      return [];
    });
    if (entries.some((e) => e.name === '.git')) return;
    seen += entries.length;
    if (seen > ENTRIES) return unread(root);
    for (const e of entries) {
      const path = join(folder, e.name);
      if (e.isFile() && (TEXT.test(e.name) || PICTURE.test(e.name))) out.push(path);
      else if (e.isDirectory() && left > 0 && !e.name.startsWith('.') && e.name !== 'node_modules')
        await walk(path, left - 1);
    }
  };
  await walk(root, depth);
  return out;
}

/** The paths that stay where they are, each with its reason. */
async function leftOut(home: string): Promise<Set<string>> {
  const text = await readFile(LEFT_OUT.replace('~', home), 'utf8').catch((e: NodeJS.ErrnoException) =>
    e.code === 'ENOENT' ? '{}' : Promise.reject(e),
  );
  const said: unknown = JSON.parse(text);
  if (!said || typeof said !== 'object' || Array.isArray(said)) throw new Error('it is not a list of paths');
  return new Set(Object.entries(said).flatMap(([path, why]) => (typeof why === 'string' && why.trim() ? [path] : [])));
}

function finding(subject: string, text: string | null): Found {
  if (PRIVATE_NAME.test(basename(subject)) || (text !== null && (EMAIL.test(text) || redactOutput(text) !== text)))
    return {
      subject,
      what: `A private document stands outside NERV: ${subject}.`,
      clears: `It is moved to ${PRIVATE}, never to Git, or ${LEFT_OUT} says why it stays.`,
    };
  const shows = text === null ? ` What shows something private goes to ${PRIVATE}, never to Git.` : '';
  return {
    subject,
    what: `A document stands outside NERV and every repository: ${subject}.`,
    clears: `It is moved into the repository it is about, is a link to a file there, or ${LEFT_OUT} says why it stays.${shows}`,
  };
}

export async function strayReading(home: string, repos: readonly Repo[]): Promise<Reading> {
  if (!repos.length) return { unread: 'NERV does not know where the repositories are on this Mac.' };
  let stays: Set<string>;
  try {
    stays = await leftOut(home);
  } catch (e) {
    return { unread: `${LEFT_OUT} cannot be read: ${whyFailed(e)}` };
  }
  const beside = new Set(repos.map((r) => dirname(r.localPath)));
  const ids = [...new Set(repos.map((r) => r.id.replaceAll('.', '\\.')))].join('|');
  const named = new RegExp(`(?<![a-z0-9])(?:nerv|${ids})(?![a-z0-9])`, 'i');
  // Many a project has the name of a common thing: inside a text only its address tells it.
  const told = new RegExp(`\\bNERV\\b|voidbrain/(?:${ids})\\b`);
  const found = new Map<string, Found>();
  // One form on every system, as the owner writes it in the list: `~/x.md`, also where Windows says `\\`.
  const short = (path: string) =>
    (path.startsWith(home + sep) ? `~${path.slice(home.length)}` : path).replaceAll(sep, '/');
  const unread = (path: string) => {
    const subject = short(path);
    found.set(subject, {
      subject,
      what: `${subject} cannot be read, so nobody knows whether it is about our projects.`,
      clears: `NERV can read it, or ${LEFT_OUT} says why it stays closed.`,
    });
  };
  for (const root of new Set([...beside, ...PLACES.map((p) => join(home, p))])) {
    // A repository that stands in the home itself: only what lies directly beside it.
    for (const path of await documentsIn(root, root === home ? 0 : DEPTH, unread)) {
      const subject = short(path);
      // A file that cannot be read is a finding of its own (`unread` below).
      const text = TEXT.test(path) ? await readFile(path, 'utf8').catch(() => undefined) : null;
      if (text === undefined) unread(path);
      else if (beside.has(root) || named.test(basename(path)) || (text !== null && told.test(text)))
        found.set(subject, finding(subject, text));
    }
  }
  for (const subject of stays) found.delete(subject);
  return { found: [...found.values()].sort((a, b) => a.subject.localeCompare(b.subject, 'en')) };
}

const NAMED = 5;
/** What the owner is asked: no job reaches these folders. */
export function strayQuestion(subjects: readonly string[]): string {
  const names = [...subjects].sort((a, b) => a.localeCompare(b, 'en'));
  const more = names.length > NAMED ? `, … (${names.length})` : '';
  return `Outside NERV and every repository: ${names.slice(0, NAMED).join(', ')}${more}. Move them in, link them, or leave them with a reason?`;
}
