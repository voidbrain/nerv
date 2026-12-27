import { formatDate, type DateLanguage } from './dates.ts';
import type { ShownTexts } from './job-changes.ts';
import type { ComparedFile, CompareSides, CompareWay, VersionComparison } from './version-compare.ts';

/** F-174-T33: the words of the compare window, and the versions it offers. */

export interface SideOption {
  value: string;
  label: string;
  group?: string;
  hint?: string;
}

const WORDS = {
  en: {
    fetched: 'fetched',
    never: 'never fetched',
    here: 'this Mac',
    checkout: "the project's own folder",
    commit: 'a commit…',
    worktrees: 'Worktrees',
    branches: 'Branches',
    listed: 'The first {listed} of {total} files are listed.',
    ignored: 'Ignored files are not shown.',
    unreadOne: 'Not read in the time or size NERV allows: 1 file. Its lines are not counted.',
    unread: 'Not read in the time or size NERV allows: {n} files. Their lines are not counted.',
    noCommon: 'These two versions have no commit in common, so everything that differs is shown.',
    gone: 'One of these versions is no longer there. Choose another one, or read the versions again.',
    busy: 'NERV is comparing other versions. Try again in a moment.',
    slow: 'The comparison took too long, so NERV stopped it. Choose two versions that are closer.',
    tooMuch: 'Git could not compare these two versions, or they differ in too many files to list.',
    failed: 'These versions cannot be compared now.',
    secret: 'These two texts look the same: they differ only in a hidden secret value.',
    hidden: 'Secret values are hidden here: a line can have changed even if it looks the same.',
    endings: 'Only the line endings differ.',
    endingsToo: 'The line endings differ too; that is not counted.',
    same: 'The text is the same.',
  },
  it: {
    fetched: 'scaricato',
    never: 'mai scaricato',
    here: 'questo Mac',
    checkout: 'la cartella del progetto',
    commit: 'un commit…',
    worktrees: 'Cartelle di lavoro',
    branches: 'Rami',
    listed: 'Sono elencati i primi {listed} file di {total}.',
    ignored: 'I file ignorati non sono mostrati.',
    unreadOne: 'Non letto nel tempo o nella dimensione che NERV concede: 1 file. Le sue righe non sono contate.',
    unread: 'Non letti nel tempo o nella dimensione che NERV concede: {n} file. Le loro righe non sono contate.',
    noCommon: 'Queste due versioni non hanno commit in comune: è mostrato tutto ciò che è diverso.',
    gone: 'Una di queste versioni non c’è più. Scegline un’altra o rileggi le versioni.',
    busy: 'NERV sta confrontando altre versioni. Riprova tra poco.',
    slow: 'Il confronto richiedeva troppo tempo e NERV l’ha fermato. Scegli due versioni più vicine.',
    tooMuch: 'Git non è riuscito a confrontare queste due versioni, o i file diversi sono troppi da elencare.',
    failed: 'Queste versioni non si possono confrontare ora.',
    secret: 'I due testi sembrano uguali: è diverso solo un valore segreto nascosto.',
    hidden: 'Qui ci sono valori segreti nascosti: una riga può essere cambiata anche se qui sembra uguale.',
    endings: 'Sono diversi solo i fine riga.',
    endingsToo: 'Sono diversi anche i fine riga, che non sono contati.',
    same: 'Il testo è uguale.',
  },
} as const;

/** A worktree against main, as last fetched; the project's own folder when it has none. */
export function firstSides(sides: CompareSides): { from: string; to: string } {
  const [first] = sides.worktrees;
  return { from: 'main', to: first ? `worktree:${first.name}` : 'checkout' };
}

/** A commit's number as a side; null when these words are none. */
export function commitSide(words: string): string | null {
  const commit = words.trim().toLowerCase();
  return /^[0-9a-f]{7,64}$/.test(commit) ? `commit:${commit}` : null;
}

/** What can be compared. `chosen` stays in the list also when the project no longer has it. */
export function sideOptions(
  sides: CompareSides,
  chosen: readonly string[],
  comparison: Pick<VersionComparison, 'from' | 'to'> | null,
  language: DateLanguage,
  options: { now?: Date; timeZone?: string } = {},
): SideOption[] {
  const w = WORDS[language];
  const main = comparison && [comparison.from, comparison.to].find((s) => s.side === 'main');
  const at = main?.seenAt && formatDate(main.seenAt, language, options);
  // Only a local main can be compared where nothing was fetched.
  const known = at
    ? ` (${w.fetched} ${at.short} ${at.time})`
    : main?.ref === sides.defaultBranch
      ? ` (${w.never})`
      : '';
  const offered: SideOption[] = [
    { value: 'main', label: sides.defaultBranch + known },
    { value: 'checkout', label: w.checkout },
    { value: 'commit', label: w.commit },
    ...sides.worktrees.map(({ name, branch }) => ({
      value: `worktree:${name}`,
      label: name,
      group: w.worktrees,
      ...(branch ? { hint: branch } : {}),
    })),
    ...sides.branches.map((name) => ({
      value: `branch:${name}`,
      label: name === sides.defaultBranch ? `${name} (${w.here})` : name,
      group: w.branches,
    })),
  ];
  const missing = [...new Set(chosen)].filter((side) => side.includes(':') && !offered.some((o) => o.value === side));
  const extra = missing.map((side) => {
    const [kind, name] = [side.slice(0, side.indexOf(':')), side.slice(side.indexOf(':') + 1)];
    return { value: side, label: kind === 'commit' ? `commit ${name.slice(0, 12)}` : name };
  });
  return [...offered.slice(0, 3), ...extra, ...offered.slice(3)];
}

/** What the list leaves out or shows in another way than asked, each with its number. */
export function sumNotes(c: VersionComparison, asked: CompareWay, language: DateLanguage): string[] {
  const w = WORDS[language];
  const number = new Intl.NumberFormat(language);
  return [
    asked === 'since-split' && c.way === 'everything' && w.noCommon,
    c.total > c.files.length &&
      w.listed.replace('{listed}', number.format(c.files.length)).replace('{total}', number.format(c.total)),
    c.unread > 0 && (c.unread === 1 ? w.unreadOne : w.unread.replace('{n}', number.format(c.unread))),
    (c.from.uncommitted || c.to.uncommitted) && w.ignored,
  ].filter((note) => note !== false);
}

/** Why there is no comparison, by the service's status. */
export function compareFailure(status: number, language: DateLanguage): string {
  const w = WORDS[language];
  if (status === 404) return w.gone;
  if (status === 409) return w.tooMuch;
  if (status === 503) return w.busy;
  if (status === 504) return w.slow;
  return w.failed;
}

/** What the two texts do not show by themselves. */
export function textNote(file: ComparedFile, { before, after, hidden }: ShownTexts, language: DateLanguage): string {
  const w = WORDS[language];
  if (before === after) return hidden ? w.secret : w.same;
  const endings = file.lineEndings && (file.added || file.removed ? w.endingsToo : !hidden && w.endings);
  return [endings, hidden && w.hidden].filter(Boolean).join(' ');
}
