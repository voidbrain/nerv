import type { DateLanguage } from './dates.ts';
import type { ChangedFile, FileText } from './file-texts.ts';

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

type Missing = Extract<FileText, { missing: string }>;

function size(bytes: number, language: DateLanguage): string {
  const [n, unit] = bytes < 1024 ? [bytes, 'B'] : bytes < 1024 ** 2 ? [bytes / 1024, 'KB'] : [bytes / 1024 ** 2, 'MB'];
  return `${new Intl.NumberFormat(language, { maximumFractionDigits: unit === 'MB' ? 1 : 0 }).format(n)} ${unit}`;
}

/** The size of a file the list cannot count lines of: before and after, once when they read the same. */
export function sizeWords(file: Pick<ChangedFile, 'before' | 'after'>, language: DateLanguage): string {
  const sizes = [file.before, file.after].filter((n) => n !== undefined).map((n) => size(n, language));
  return [...new Set(sizes)].join(' → ');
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
      ? 'Il nome di questo file non è un testo valido, quindi qui non si può mostrare.'
      : 'The name of this file is not valid text, so it cannot be shown here.';
  return it
    ? 'Un collegamento a un altro file o progetto: non c’è testo da confrontare.'
    : 'A link to another file or project: there is no text to compare.';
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
