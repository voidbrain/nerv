import type { DateLanguage } from './dates.ts';
import type { ChangedFile } from './file-texts.ts';
import type { FileComparison } from './version-compare.ts';

/** F-216-T04: how the page shows a changed file: a diff of its two texts, or one of them. */
export type FileView = 'side' | 'inline' | 'original' | 'modified';

/** The views a file can have; two texts beside each other need a wide panel. */
export function fileViews(state: ChangedFile['state'], wide: boolean): FileView[] {
  return [
    ...(wide ? (['side'] as const) : []),
    'inline',
    ...(state === 'added' ? [] : (['original'] as const)),
    ...(state === 'deleted' ? [] : (['modified'] as const)),
  ];
}

/** The view kept on the device, when this file has it; else its diff. */
export function viewOf(kept: string | null, views: readonly FileView[]): FileView {
  return views.find((v) => v === kept) ?? views[0]!;
}

/** A file's side as the page gets it: a job's change (F-216-T04) or a comparison's (F-174-T32). */
type Side = FileComparison['before'];
type Missing = Extract<Side, { missing: string }>;

/** A name with its unseen signs written out, as the code view does: one that turns the text round shows another name. */
export const plainName = (name: string): string =>
  name.replace(
    /[\p{Cc}\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/gu,
    (sign) => `[U+${sign.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}]`,
  );

function size(bytes: number, language: DateLanguage): string {
  const [n, unit] = bytes < 1024 ? [bytes, 'B'] : bytes < 1024 ** 2 ? [bytes / 1024, 'KB'] : [bytes / 1024 ** 2, 'MB'];
  return `${new Intl.NumberFormat(language, { maximumFractionDigits: unit === 'MB' ? 1 : 0 }).format(n)} ${unit}`;
}

/** The size of a file the list cannot count lines of: before and after, once when they read the same. */
export function sizeWords(file: Pick<ChangedFile, 'before' | 'after'>, language: DateLanguage): string {
  const sizes = [file.before, file.after].filter((n) => n !== undefined).map((n) => size(n, language));
  return [...new Set(sizes)].join(' → ');
}

/** The commits a submodule pointed to before and after, shortened for a list row. */
export function commitWords(commits: ChangedFile['commits']): string {
  if (!commits) return '';
  const { before, after } = commits;
  if (before && after) return before === after ? after.slice(0, 7) : `${before.slice(0, 7)} → ${after.slice(0, 7)}`;
  return (after ?? before ?? '').slice(0, 7);
}

function submoduleWords(commits: ChangedFile['commits'], language: DateLanguage): string {
  const it = language === 'it';
  const tail = it ? 'il contenuto non è confrontato.' : 'its contents are not compared.';
  const { before, after } = commits ?? {};
  if (before && after) {
    const what = before === after ? `commit ${after}` : `commit ${before} → ${after}`;
    return it ? `Un sottomodulo (${what}): ${tail}` : `A submodule (${what}): ${tail}`;
  }
  if (after)
    return it
      ? `Un sottomodulo (aggiunto al commit ${after}): ${tail}`
      : `A submodule (added at commit ${after}): ${tail}`;
  if (before)
    return it
      ? `Un sottomodulo (rimosso, prima al commit ${before}): ${tail}`
      : `A submodule (removed, was commit ${before}): ${tail}`;
  return it ? `Un sottomodulo: ${tail}` : `A submodule: ${tail}`;
}

/** Why a file's text is not shown. */
export function missingWords(file: Missing, language: DateLanguage): string {
  const big = file.size === undefined ? '' : size(file.size, language);
  const it = language === 'it';
  if (file.missing === 'binary')
    return it
      ? `Un file binario (${big}): non c’è testo da confrontare.`
      : `A binary file (${big}): there is no text to compare.`;
  if (file.missing === 'large')
    return it
      ? `Troppo grande da mostrare qui (${big}, oltre 256 KB).`
      : `Too large to show here (${big}, over 256 KB).`;
  if (file.missing === 'name')
    return it
      ? 'Il nome di questo file non è un testo valido o è troppo lungo, quindi qui non si può mostrare.'
      : 'The name of this file is not valid text or is too long, so it cannot be shown here.';
  if (file.missing === 'filter')
    return it
      ? 'Conservato con Git LFS o un altro filtro: il contenuto non è confrontato.'
      : 'Kept with Git LFS or another filter: its contents are not compared.';
  if (file.missing === 'unread')
    return it
      ? 'Non letto: supera il tempo o la dimensione che NERV concede a una cartella di lavoro.'
      : 'Not read: over the time or size NERV allows for a worktree.';
  if (file.missing === 'assumed')
    return it
      ? 'Cambiato o cancellato sul disco, ma in questa cartella Git ha l’ordine di non guardarlo: non è confrontato.'
      : 'Changed or deleted on disk, but Git was told not to look at it in this worktree: it is not compared.';
  if (file.missing === 'repository')
    return it
      ? 'Un altro repository dentro questo: non viene aperto.'
      : 'Another repository inside this one: it is not opened.';
  if (file.missing === 'submodule')
    return submoduleWords('commit' in file && file.commit ? { after: file.commit } : undefined, language);
  if (file.missing === 'keys')
    return it
      ? 'Dal nome può contenere chiavi o password: NERV non lo apre, come nella finestra File.'
      : 'By its name it can hold keys or passwords: NERV does not open it, as in the Files window.';
  if (file.missing === 'unreadable')
    return it ? 'NERV non è riuscito a leggere questo file.' : 'NERV could not read this file.';
  return it
    ? 'Un collegamento a un altro file o progetto: non c’è testo da confrontare.'
    : 'A link to another file or project: there is no text to compare.';
}

export interface ShownTexts {
  before: string;
  after: string;
  /** Secret values are hidden in either text. */
  hidden: boolean;
}

const subCommit = (side: Side): string | undefined =>
  'missing' in side && side.missing === 'submodule' && 'commit' in side ? side.commit : undefined;

/** A file's two texts, empty where it is absent; or why they are not shown, in words. */
export function shownTexts(
  { before, after }: { before: Side; after: Side },
  language: DateLanguage,
): ShownTexts | string {
  const sides = [before, after];
  if (sides.some((side) => 'missing' in side && side.missing === 'submodule'))
    return submoduleWords({ before: subCommit(before), after: subCommit(after) }, language);
  const missing = sides.find((side) => 'missing' in side && side.missing !== 'absent');
  if (missing && 'missing' in missing) return missingWords(missing, language);
  const [was, is] = sides.map((side) => ('text' in side ? side.text : ''));
  return { before: was!, after: is!, hidden: sides.some((side) => 'text' in side && side.hidden) };
}

export interface TreeEntry {
  path: string;
  name: string;
  kind: 'file' | 'folder';
  children?: TreeEntry[];
}

/** Paths as 🧱 Bricks' file tree takes them: folders first, then by name. */
export function fileTree(paths: readonly string[]): TreeEntry[] {
  const top: TreeEntry[] = [];
  const folders = new Map<string, TreeEntry[]>([['', top]]);
  const within = (folder: string): TreeEntry[] => {
    const known = folders.get(folder);
    if (known) return known;
    const children: TreeEntry[] = [];
    folders.set(folder, children);
    const at = folder.lastIndexOf('/');
    within(folder.slice(0, Math.max(at, 0))).push({
      path: folder,
      name: folder.slice(at + 1),
      kind: 'folder',
      children,
    });
    return children;
  };
  for (const path of paths) {
    const at = path.lastIndexOf('/');
    within(path.slice(0, Math.max(at, 0))).push({ path, name: path.slice(at + 1), kind: 'file' });
  }
  for (const entries of folders.values())
    entries.sort((a, b) => (a.kind === b.kind ? (a.name < b.name ? -1 : 1) : a.kind === 'folder' ? -1 : 1));
  return top;
}

const LINE = 19;
const TALLEST = 480;

/** The height of the code in px: the file's own up to a limit; an inline diff has the new text and the removed lines. */
export function viewHeight(texts: readonly string[], view: FileView, removed = 0): number {
  const lines = texts.map((t) => t.split('\n').length);
  const shown = view === 'inline' ? (lines.at(-1) ?? 0) + removed : Math.max(...lines);
  return Math.min(TALLEST, shown * LINE + 2 * LINE);
}
