/**
 * F-174-T76: remembering whether the Coding page's windows are hidden, the button's words with counts, and when Alt+0
 * toggles them. Plain TypeScript so unit tests run it without Angular.
 */
import type { Lang } from '../../src/lang.ts';
import { messages } from './i18n.ts';

export const WINDOWS_HIDDEN_KEY = 'nerv.coding.windowsHidden';
export const HIDE_WINDOWS_KEY = 'Alt+0';
/** Same breakpoint as the presets container query and Bricks' narrowWidth. */
export const NARROW_WINDOWS_PX = 720;

export type FlagStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

interface KeyTarget {
  closest?(selector: string): { getAttribute(name: string): string | null } | null;
}

interface HideKeyEvent {
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  code: string;
  repeat: boolean;
  defaultPrevented: boolean;
}

const TYPING_SELECTOR = 'bx-terminal, .xterm, textarea, [role=textbox], [role=searchbox], [role=combobox]';
const NON_TEXT_INPUT = new Set(['button', 'checkbox', 'color', 'file', 'image', 'radio', 'range', 'reset', 'submit']);

function defaultStorage(): FlagStorage | undefined {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage;
  } catch {
    return undefined;
  }
}

export function readWindowsHidden(storage: FlagStorage | null | undefined = defaultStorage()): boolean {
  try {
    return storage?.getItem(WINDOWS_HIDDEN_KEY) === '1';
  } catch {
    return false;
  }
}

export function saveWindowsHidden(hidden: boolean, storage: FlagStorage | null | undefined = defaultStorage()): void {
  try {
    if (hidden) storage?.setItem(WINDOWS_HIDDEN_KEY, '1');
    else storage?.removeItem(WINDOWS_HIDDEN_KEY);
  } catch {
    // A private window or blocked storage forgets the choice on reload.
  }
}

export function hideWindowsLabel(hidden: boolean, count: number, waiting: number, lang: Lang): string {
  const t = messages[lang];
  if (!hidden) return t.tmHideWindows;
  const show = count === 1 ? t.tmShowWindow : t.tmShowWindows.replace('{n}', String(count));
  if (waiting <= 0) return show;
  const waits = waiting === 1 ? t.tmWaitingOne : t.tmWaitingMany.replace('{n}', String(waiting));
  return `${show} · ${waits}`;
}

export function isHideWindowsKey(event: HideKeyEvent): boolean {
  return (
    !event.defaultPrevented &&
    !event.repeat &&
    event.altKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.shiftKey &&
    event.code === 'Digit0'
  );
}

/** Whether the key's target is a text field or a terminal, where Alt+0 belongs to the field or the program. */
export function isTypingTarget(target: unknown): boolean {
  if (!target || typeof target !== 'object' || typeof (target as KeyTarget).closest !== 'function') return false;
  const el = target as Required<KeyTarget>;
  if (el.closest(TYPING_SELECTOR)) return true;
  const editable = el.closest('[contenteditable]');
  if (editable && editable.getAttribute('contenteditable')?.toLowerCase() !== 'false') return true;
  const input = el.closest('input');
  if (input) return !NON_TEXT_INPUT.has((input.getAttribute('type') ?? 'text').toLowerCase());
  return false;
}
