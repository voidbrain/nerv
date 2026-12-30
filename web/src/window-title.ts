/** Shared window title and place helpers for the Coding page's windows and their standalone browser windows. */
import { presetLayout, type WindowPreset } from '@voidbrain/bricks/components';
import { shownName } from '../../src/files-view.ts';
import type { SavedWindow, TerminalList } from '../../src/terminal-view.ts';
import { FILES_IDS, NO_FOLDER, NO_PROJECT, hostOf, placed } from '../../src/terminal-windows.ts';
import type { FileAt } from './files-window.ts';
import type { Language } from './language.ts';
import { FULL_BAND, inBand, type PlacementBand } from './windows-placement.ts';

/** The places of the Files window that are folders of the home folder; their names are the Mac's own. */
export const HOME_PLACES: Record<string, string> = {
  desktop: 'Desktop',
  downloads: 'Downloads',
  documents: 'Documents',
};

type Words = ReturnType<Language['t']>;

export function folderLabel(folder: string, list: TerminalList | null, t: Words): string {
  return folder === 'home' ? t.tmHome : (list?.folders.find((f) => f.id === folder)?.label ?? folder);
}

export function windowFolder(w: SavedWindow): FileAt | null {
  return w.folder === NO_FOLDER ? null : { place: w.folder, path: w.path ?? '' };
}

/** A place of the Files window (src/files.ts): "project:relay" is the terminals' folder "relay". */
export function placeLabel(id: string, list: TerminalList | null, t: Words): string {
  return HOME_PLACES[id] ?? hostOf(id) ?? folderLabel(id.replace(/^project:/, ''), list, t);
}

/** Whether a window shows another computer: its terminal, its folder or its file. */
export function isRemoteWindow(w: SavedWindow): boolean {
  return !!w.host || (!!w.show && hostOf(w.folder) !== undefined);
}

export function terminalStateWord(id: string, list: TerminalList | null, t: Words): string {
  const terminal = list?.terminals.find((x) => x.id === id);
  if (!terminal) return t.tmStateClosed;
  return terminal.connecting ? t.tmStateConnecting : t.tmStateOpen;
}

/** F-174-T51: what an agent window offers once its terminal ended, or its conversation was not found. */
export function pastAgent(
  w: SavedWindow,
  list: TerminalList | null,
): { agent: string; again?: 'says' | 'silent'; gone?: true } | undefined {
  const agent = list?.agents.find((a) => a.id === w.agent);
  if (!list || !agent) return undefined;
  const gone = list.terminals.find((x) => x.id === w.id)?.gone;
  return {
    agent: agent.name,
    ...(w.conversation && agent.continues && { again: agent.continues }),
    ...(gone && { gone }),
  };
}

/** The window's title; a second one of its kind in the same folder is "Terminal 2" or "Codex 2". Files windows count on. */
export const windowTitle = (...of: Parameters<typeof titleOf>): string => shownName(titleOf(...of));

function titleOf(w: SavedWindow, windows: readonly SavedWindow[], list: TerminalList | null, t: Words): string {
  if (w.show === 'files') {
    const n = FILES_IDS.indexOf(w.id) + 1;
    const folder = windowFolder(w);
    const names = folder ? [folder.path.split('/').at(-1), hostOf(folder.place)].filter(Boolean) : [];
    if (folder && !names.length) names.push(placeLabel(folder.place, list, t));
    return [`${t.fwTitle}${n > 1 ? ` ${n}` : ''}`, ...names].join(' · ');
  }
  if (w.show === 'database') return [t.dbTitle, w.path?.split('/').at(-1)].filter(Boolean).join(' · ');
  if (w.show === 'git')
    return [t.gitTitle, w.folder !== NO_PROJECT && folderLabel(w.folder, list, t)].filter(Boolean).join(' · ');
  if (w.show === 'file') return `${w.path?.split('/').at(-1)} · ${placeLabel(w.folder, list, t)}`;
  const same = windows.filter(
    (x) => x.folder === w.folder && x.within === w.within && x.agent === w.agent && x.host === w.host,
  );
  const n = same.findIndex((x) => x.id === w.id) + 1;
  const agent = list?.agents.find((a) => a.id === w.agent)?.name;
  return `${agent ?? t.tmOne}${n > 1 ? ` ${n}` : ''} · ${w.host ?? folderLabel(w.folder, list, t)}${w.within ? `/${w.within}` : ''}`;
}

/** Arranges `windows` with a Bricks preset scaled into `band`. */
export const tiled = (windows: SavedWindow[], preset: WindowPreset, band: PlacementBand = FULL_BAND): SavedWindow[] =>
  placed(
    windows,
    presetLayout(
      preset,
      windows.map((w) => w.id),
    ).map((place) => inBand(place, band)),
  );
