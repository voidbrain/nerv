/**
 * F-174-T38: which version of a text the owner's selected lines are from, for an agent (src/terminal-selection.ts).
 * Plain TypeScript for the page. The words are English: an agent reads them.
 */
import { projectOf } from './folder-order.ts';
import { selectionFits, type CodeVersion, type SelectedCode } from './terminal-view.ts';
import type { CompareSide, VersionComparison } from './version-compare.ts';

/** Lines as 🧱 Bricks' code view gives them; `side` where two texts are compared. */
export interface SelectedLines {
  firstLine: number;
  lastLine: number;
  text: string;
  side?: 'before' | 'after';
}
type Lines = Pick<SelectedCode, 'firstLine' | 'lastLine' | 'text'>;

const lines = ({ firstLine, lastLine, text }: SelectedLines): Lines => ({
  firstLine,
  lastLine,
  ...(selectionFits(text) && { text }),
});

const folderName = (place: string): string =>
  place.startsWith('ssh:') ? `on the computer ${place.slice(4)}` : `folder ${projectOf(place) || place}`;

/** A file of the Files window; `unsaved`: the editor holds changes. */
export const ofFile = (
  selected: SelectedLines,
  at: { place: string; path: string; unsaved: boolean },
): SelectedCode => ({
  ...lines(selected),
  file: at.path,
  version: { name: folderName(at.place), state: at.unsaved ? 'unsaved' : 'disk' },
  from: 'file',
});

function sides(
  selected: SelectedLines,
  file: { path: string; from?: string },
  before: CodeVersion,
  after: CodeVersion,
): Pick<SelectedCode, 'file' | 'version' | 'compare'> {
  return selected.side === 'before'
    ? { file: file.from ?? file.path, version: before, compare: { side: 'left', against: after } }
    : { file: file.path, version: after, compare: { side: 'right', against: before } };
}

/** A file of a coding job's changes. */
export const ofJob = (
  selected: SelectedLines,
  file: { path: string; from?: string },
  job: { id: string; base: string; head: string },
): SelectedCode => ({
  ...lines(selected),
  ...sides(
    selected,
    file,
    { name: 'before the job', commit: job.base },
    { name: `coding job ${job.id}`, commit: job.head },
  ),
  from: 'changes',
});

function versionOf({ side, ref, commit, uncommitted }: CompareSide): CodeVersion {
  const name = side.startsWith('commit:')
    ? undefined
    : side.startsWith('worktree:')
      ? side.replace(':', ' ')
      : side === 'checkout'
        ? "the project's own folder"
        : (ref ?? side.replace(/^branch:/, ''));
  return {
    ...(name && { name }),
    ...(commit && { commit }),
    ...(uncommitted && { state: 'disk' as const }),
  };
}

/** A file of two versions; "since the split" compares with the commit both have, not with the first version itself. */
export function ofComparison(
  selected: SelectedLines,
  file: { path: string; from?: string },
  { from, to, way, common }: Pick<VersionComparison, 'from' | 'to' | 'way' | 'common'>,
): SelectedCode {
  const first = versionOf(from);
  const before =
    way === 'since-split' && common
      ? { name: `where it split from ${first.name ?? first.commit}`, commit: common }
      : first;
  return { ...lines(selected), ...sides(selected, file, before, versionOf(to)), from: 'compare' };
}
