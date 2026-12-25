/** F-174-T76: remembering hidden windows in storage, button words in both languages, and the Alt+0 shortcut guard. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  HIDE_WINDOWS_KEY,
  WINDOWS_HIDDEN_KEY,
  hideWindowsLabel,
  isHideWindowsKey,
  isTypingTarget,
  readWindowsHidden,
  saveWindowsHidden,
  type FlagStorage,
} from '../web/src/windows-hidden.ts';
// linkedom's own type declarations do not check under this project's settings: load it untyped.
const { parseHTML } = (await import('linkedom' as string)) as { parseHTML: (html: string) => { document: Document } };

function memoryStorage(): { storage: FlagStorage; entries: Map<string, string> } {
  const entries = new Map<string, string>();
  return {
    entries,
    storage: {
      getItem: (key) => entries.get(key) ?? null,
      setItem: (key, value) => void entries.set(key, value),
      removeItem: (key) => void entries.delete(key),
    },
  };
}

test('remembering hidden windows uses one small key and tolerates missing or refused storage', () => {
  const { storage, entries } = memoryStorage();
  assert.equal(readWindowsHidden(storage), false);

  saveWindowsHidden(true, storage);
  assert.equal(readWindowsHidden(storage), true);
  assert.deepEqual([...entries.entries()], [[WINDOWS_HIDDEN_KEY, '1']]);

  saveWindowsHidden(false, storage);
  assert.equal(readWindowsHidden(storage), false);
  assert.deepEqual([...entries.entries()], []);

  for (const weird of ['', '0', 'true', 'yes']) {
    entries.set(WINDOWS_HIDDEN_KEY, weird);
    assert.equal(readWindowsHidden(storage), false);
  }

  assert.equal(readWindowsHidden(undefined), false);
  assert.equal(readWindowsHidden(null), false);
  assert.doesNotThrow(() => saveWindowsHidden(true, undefined));
  assert.doesNotThrow(() => saveWindowsHidden(false, null));

  const refused: FlagStorage = {
    getItem() {
      throw new Error('blocked');
    },
    setItem() {
      throw new Error('blocked');
    },
    removeItem() {
      throw new Error('blocked');
    },
  };
  assert.equal(readWindowsHidden(refused), false);
  assert.doesNotThrow(() => saveWindowsHidden(true, refused));
  assert.doesNotThrow(() => saveWindowsHidden(false, refused));
});

test('button words in English and Italian with window count and waiting agents', () => {
  assert.equal(hideWindowsLabel(false, 1, 0, 'en'), 'Hide windows');
  assert.equal(hideWindowsLabel(false, 3, 2, 'en'), 'Hide windows');
  assert.equal(hideWindowsLabel(true, 1, 0, 'en'), 'Show 1 window');
  assert.equal(hideWindowsLabel(true, 3, 0, 'en'), 'Show 3 windows');
  assert.equal(hideWindowsLabel(true, 1, 1, 'en'), 'Show 1 window · 1 waits for you');
  assert.equal(hideWindowsLabel(true, 3, 1, 'en'), 'Show 3 windows · 1 waits for you');
  assert.equal(hideWindowsLabel(true, 3, 2, 'en'), 'Show 3 windows · 2 wait for you');

  assert.equal(hideWindowsLabel(false, 1, 0, 'it'), 'Nascondi le finestre');
  assert.equal(hideWindowsLabel(false, 3, 2, 'it'), 'Nascondi le finestre');
  assert.equal(hideWindowsLabel(true, 1, 0, 'it'), 'Mostra 1 finestra');
  assert.equal(hideWindowsLabel(true, 3, 0, 'it'), 'Mostra 3 finestre');
  assert.equal(hideWindowsLabel(true, 1, 1, 'it'), 'Mostra 1 finestra · 1 ti aspetta');
  assert.equal(hideWindowsLabel(true, 3, 1, 'it'), 'Mostra 3 finestre · 1 ti aspetta');
  assert.equal(hideWindowsLabel(true, 3, 2, 'it'), 'Mostra 3 finestre · 2 ti aspettano');
});

test('Alt+0 matches Digit0 regardless of Option-altered key and rejects other chords', () => {
  assert.equal(HIDE_WINDOWS_KEY, 'Alt+0');
  const base = {
    altKey: true,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    code: 'Digit0',
    repeat: false,
    defaultPrevented: false,
  };
  assert.equal(isHideWindowsKey(base), true);
  assert.equal(isHideWindowsKey({ ...base, altKey: false }), false);
  assert.equal(isHideWindowsKey({ ...base, code: 'Digit1' }), false);
  assert.equal(isHideWindowsKey({ ...base, ctrlKey: true }), false);
  assert.equal(isHideWindowsKey({ ...base, metaKey: true }), false);
  assert.equal(isHideWindowsKey({ ...base, shiftKey: true }), false);
  assert.equal(isHideWindowsKey({ ...base, repeat: true }), false);
  assert.equal(isHideWindowsKey({ ...base, defaultPrevented: true }), false);
});

test('Alt+0 skips text fields and terminals, and works on window frames and buttons', () => {
  const { document } = parseHTML(`
    <main>
      <section class="bx-wl-window" tabindex="0">
        <bx-terminal><div class="xterm"><textarea class="xterm-helper-textarea"></textarea></div></bx-terminal>
      </section>
      <textarea id="notes"></textarea>
      <input id="plain" />
      <input id="search" type="search" />
      <input id="check" type="checkbox" />
      <input id="radio" type="radio" />
      <div id="ed-on" contenteditable="true"><span id="ed-child">x</span></div>
      <div id="ed-bare" contenteditable></div>
      <div id="ed-off" contenteditable="false"></div>
      <div id="box" role="textbox"></div>
      <div id="combo" role="combobox"></div>
      <button id="btn">Hide</button>
    </main>
  `);

  assert.equal(isTypingTarget(document.querySelector('bx-terminal')), true);
  assert.equal(isTypingTarget(document.querySelector('.xterm')), true);
  assert.equal(isTypingTarget(document.querySelector('.xterm-helper-textarea')), true);
  assert.equal(isTypingTarget(document.getElementById('notes')), true);
  assert.equal(isTypingTarget(document.getElementById('plain')), true);
  assert.equal(isTypingTarget(document.getElementById('search')), true);
  assert.equal(isTypingTarget(document.getElementById('ed-on')), true);
  assert.equal(isTypingTarget(document.getElementById('ed-child')), true);
  assert.equal(isTypingTarget(document.getElementById('ed-bare')), true);
  assert.equal(isTypingTarget(document.getElementById('box')), true);
  assert.equal(isTypingTarget(document.getElementById('combo')), true);

  assert.equal(isTypingTarget(document.querySelector('.bx-wl-window')), false);
  assert.equal(isTypingTarget(document.getElementById('btn')), false);
  assert.equal(isTypingTarget(document.getElementById('check')), false);
  assert.equal(isTypingTarget(document.getElementById('radio')), false);
  assert.equal(isTypingTarget(document.getElementById('ed-off')), false);
  assert.equal(isTypingTarget(null), false);
});
