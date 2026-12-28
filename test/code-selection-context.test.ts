import assert from 'node:assert/strict';
import test from 'node:test';
import {
  selectionContext,
  selectionLedgerNote,
  selectionPaste,
  type CodeSelection,
} from '../src/code-selection-context.ts';
import { PasteMode } from '../src/terminal-paste.ts';

const ESC = String.fromCharCode(27);
const selection = (over: Partial<CodeSelection> = {}): CodeSelection => ({
  file: 'src/example.ts',
  firstLine: 10,
  lastLine: 12,
  text: 'const a = 1;\nconst b = 2;\nconst c = 3;',
  version: { kind: 'commit', branch: 'feature/x', commit: 'abc1234' },
  window: 'Code',
  ...over,
});
const pasteOn = () => {
  const mode = new PasteMode();
  mode.see(new TextEncoder().encode(`${ESC}[?2004h`));
  return mode;
};

test('the context names file, lines, version and carries the lines', () => {
  const { text, withText } = selectionContext(selection());
  assert.equal(withText, true);
  assert.match(text, /src\/example\.ts/);
  assert.match(text, /lines 10-12/);
  assert.match(text, /feature\/x @ abc1234/);
  assert.match(text, /const b = 2;/);
});

test('a file as on disk and a comparison say so', () => {
  assert.match(selectionContext(selection({ version: { kind: 'disk' } })).text, /as on disk/);
  const compared = selectionContext(
    selection({ compare: { side: 'right', against: 'main @ 9f9f9f9' } }),
  ).text;
  assert.match(compared, /right side/);
  assert.match(compared, /compared with main @ 9f9f9f9/);
});

test('a single line is named as one line', () => {
  assert.match(selectionContext(selection({ firstLine: 7, lastLine: 7 })).text, /line 7\b/);
});

test('secrets are hidden before the text leaves', () => {
  const key = 'sk-' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6';
  const { text } = selectionContext(selection({ text: `const token = "${key}";` }));
  assert.ok(!text.includes(key));
  assert.match(text, /\[redacted\]/);
});

test('over 400 lines or 32 KB the text is left out and the context says so', () => {
  const many = Array.from({ length: 401 }, (_, i) => `line ${i}`).join('\n');
  const long = selectionContext(selection({ text: many, lastLine: 410 }));
  assert.equal(long.withText, false);
  assert.ok(!long.text.includes('line 5\n'));
  assert.match(long.text, /too long/);
  const wide = selectionContext(selection({ text: 'x'.repeat(32 * 1024 + 1) }));
  assert.equal(wide.withText, false);
  assert.match(wide.text, /src\/example\.ts/);
});

test('paste is marked, and no line break reaches the pty outside the marks', () => {
  const sent = selectionPaste(selection(), pasteOn());
  assert.ok(sent.startsWith(`${ESC}[200~`));
  assert.ok(sent.endsWith(`${ESC}[201~`));
  const outside = sent.slice(`${ESC}[200~`.length, -`${ESC}[201~`.length);
  assert.ok(outside.includes('const b = 2;'));
  assert.equal(sent.replace(/\x1b\[20[01]~/g, '').includes('\n'), false);
  assert.equal(sent.endsWith('\r'), false);
  assert.equal(sent.startsWith('\r'), false);
});

test('a program that asked for no paste marks gets file and lines on one line, without the text', () => {
  const sent = selectionPaste(selection(), new PasteMode());
  assert.doesNotMatch(sent, /[\r\n]/);
  assert.match(sent, /src\/example\.ts/);
  assert.match(sent, /10-12/);
  assert.ok(!sent.includes('const b'));
});

test('the ledger note keeps file, lines and window, never the text', () => {
  const note = selectionLedgerNote(selection());
  assert.deepEqual(note, { file: 'src/example.ts', firstLine: 10, lastLine: 12, window: 'Code' });
  assert.ok(!JSON.stringify(note).includes('const'));
});
